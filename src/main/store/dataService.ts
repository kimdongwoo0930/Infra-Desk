// main이 가진 원본: 설정, 서버·그룹, 키 목록, 비밀값. 바꾸는 일은 한 줄로 선다. Electron을 가져오지 않는다
import { randomUUID } from 'node:crypto'
import type { DataUsage } from '../../shared/models/app'
import type { KeyInput, KeyInspection, SshKey } from '../../shared/models/keys'
import type { Result } from '../../shared/models/result'
import { NAME_MAX, type Server, type ServerDraft, type ServerGroup } from '../../shared/models/server'
import type { Settings } from '../../shared/models/settings'
import * as rules from '../../shared/serverRules'
import { fail, sameName, type Failure, type ServerData } from '../../shared/serverRules'
import { ensureSshDir, moveFile, setMode, sshTarget } from '../keys/fixKey'
import { inspectKey } from '../keys/inspectKey'
import { expandPath, samePath, tildify } from '../paths'
import { ensureDir, errorCode, reasonOf, type Report, type WriteText } from './jsonDoc'
import { keyDoc } from './keyData'
import { Queue } from './queue'
import { NoEncryption, SecretStore, type Cipher } from './secrets'
import { serverDoc } from './serverData'
import { SettingsStore } from './settingsStore'

export interface DataOptions {
  dir: string
  /** `~`를 푸는 홈 폴더 */
  home: string
  cipher: Cipher
  /** 읽거나 저장하지 못한 것을 사용자에게 알린다 */
  report: Report
  /** 테스트에서 쓰기 실패를 만든다 */
  write?: WriteText
}

const NO_ENCRYPTION = '이 컴퓨터에서 암호화를 쓸 수 없어서 저장하지 않았어요'

/** 키 암호의 길이 */
const PASSPHRASE_MAX = 1024

export function createData({ dir, home, cipher, report, write }: DataOptions) {
  ensureDir(dir)
  const settings = new SettingsStore(dir, write)
  const servers = serverDoc(dir, write)
  const keys = keyDoc(dir, write)
  const secrets = new SecretStore(dir, cipher, write)
  /** 저장하지 않기로 한 키 암호. 앱이 켜진 동안만 */
  const sessionPassphrases = new Map<string, string>()
  const queue = new Queue()

  settings.load(report)
  servers.load(report)
  keys.load(report)
  secrets.load(report)

  /** 쓰지 못하면 알리고 실패로 돌려준다. 메모리의 값은 저장에 성공해야 바뀐다 */
  const change = <T>(task: () => Promise<Result<T>>): Promise<Result<T>> =>
    queue.run(async () => {
      try {
        return await task()
      } catch (error) {
        if (error instanceof NoEncryption) return fail('no-encryption', NO_ENCRYPTION)
        const message = `저장하지 못했어요. ${reasonOf(error)}`
        report({ title: '저장하지 못했어요', body: reasonOf(error) })
        return fail('write-failed', message)
      }
    })

  const done: Result<void> = { ok: true, value: undefined }

  /** 복사본을 고치고 저장한다 */
  const changeServers = (edit: (data: ServerData) => Failure | null): Promise<Result<void>> =>
    change(async () => {
      const next = structuredClone(servers.data)
      const error = edit(next)
      if (error) return error
      await servers.save(next)
      return done
    })

  const listServers = (): Server[] =>
    structuredClone(servers.data.servers).map((server) =>
      server.auth.kind === 'password'
        ? { ...server, auth: { kind: 'password', saved: secrets.has(`server:${server.id}`) } }
        : server
    )

  const listKeys = (): SshKey[] =>
    structuredClone(keys.data.keys).map((key) =>
      key.passphrase === 'keychain' && !secrets.has(`key:${key.id}`) ? { ...key, passphrase: 'session' } : key
    )

  async function saveServer(draft: ServerDraft): Promise<Result<Server>> {
    const invalid = rules.checkDraft(servers.data, draft, (id) => keys.data.keys.some((k) => k.id === id))
    if (invalid) return invalid

    const { password, auth: draftAuth, ...rest } = draft
    const id = randomUUID()
    let auth: Server['auth']
    if (draftAuth.kind === 'key-path') {
      const wanted = expandPath(draftAuth.path, home)
      const key = keys.data.keys.find((k) => wanted && samePath(expandPath(k.path, home) ?? '', wanted))
      if (!key) return fail('invalid-key', '키를 골라주세요')
      auth = { kind: 'key', keyId: key.id }
    } else if (draftAuth.kind === 'password') {
      auth = { kind: 'password', saved: password !== undefined }
    } else {
      auth = draftAuth
    }

    const next = structuredClone(servers.data)
    const server: Server = {
      ...rest,
      auth,
      id,
      name: rest.name.trim(),
      order: rules.serversOf(next, rest.groupId).length,
      viaTailscale: rest.source === 'tailscale' || rules.isTailscaleName(rest.host)
    }
    next.servers.push(server)

    const secret = auth.kind === 'password' && password !== undefined
    if (secret) await secrets.set(`server:${id}`, password)
    try {
      await servers.save(next)
    } catch (error) {
      if (secret) await secrets.remove([`server:${id}`]).catch(() => {})
      throw error
    }
    return { ok: true, value: structuredClone(server) }
  }

  async function addKey(input: KeyInput): Promise<Result<SshKey>> {
    const passphrase = input.passphrase && input.passphrase.length <= PASSPHRASE_MAX ? input.passphrase : undefined
    let inspected = await inspectKey(input.path, home)
    if (!inspected.ok) return inspected
    const found = inspected.value

    const name = input.name.trim()
    if (!name) return fail('invalid-name', '이름을 넣어주세요')
    if (name.length > NAME_MAX) return fail('invalid-name', `이름은 ${NAME_MAX}자까지예요`)
    if (keys.data.keys.some((k) => sameName(k.name, name))) return fail('duplicate-name', '같은 이름의 키가 있어요')

    const move = input.moveToSsh && found.absolute !== sshTarget(found.absolute, home)
    const target = move ? sshTarget(found.absolute, home) : found.absolute
    const taken = [found.absolute, target]
    if (keys.data.keys.some((k) => taken.some((path) => samePath(expandPath(k.path, home) ?? '', path)))) {
      return fail('duplicate-path', '이미 추가한 키 파일이에요')
    }

    if (found.encrypted) {
      if (!passphrase) return fail('passphrase-required', '키 암호를 넣어주세요')
      // 진짜로 풀어 봐야 맞는지 안다
      inspected = await inspectKey(input.path, home, passphrase)
      if (!inspected.ok) return inspected
    }
    const { type, fingerprint, encrypted, mode, link } = inspected.value

    const fixMode = input.fixMode && found.tooOpen
    if ((fixMode || move) && link) {
      return fail('link', '바로 가기(링크) 파일이라 권한을 고치거나 옮기지 않아요')
    }
    const remember = encrypted && input.savePassphrase
    if (remember && !(await secrets.available())) return fail('no-encryption', NO_ENCRYPTION)

    const key: SshKey = {
      id: randomUUID(),
      name,
      path: tildify(target, home),
      type,
      fingerprint,
      passphrase: !encrypted ? 'none' : remember ? 'keychain' : 'session'
    }

    // 파일을 바꾼 뒤에 저장하지 못하면 되돌린다
    const undo: (() => Promise<unknown>)[] = []
    try {
      if (move) {
        try {
          await ensureSshDir(home)
          await moveFile(found.absolute, target)
        } catch (error) {
          if (errorCode(error) === 'EEXIST') {
            return fail('move-exists', '~/.ssh에 같은 이름의 파일이 있어요. 덮어쓰지 않았어요')
          }
          return fail('move-failed', `옮기지 못했어요. ${reasonOf(error)}`)
        }
        undo.push(() => moveFile(target, found.absolute))
      }
      if (fixMode) {
        try {
          await setMode(target, 0o600)
        } catch (error) {
          await revert(undo)
          return fail('mode-failed', `권한을 고치지 못했어요. ${reasonOf(error)}`)
        }
        undo.push(() => setMode(target, parseInt(mode!, 8)))
      }
      if (remember) {
        await secrets.set(`key:${key.id}`, passphrase!)
        undo.push(() => secrets.remove([`key:${key.id}`]))
      }
      await keys.save({ keys: [...keys.data.keys, key] })
    } catch (error) {
      await revert(undo)
      throw error
    }
    if (encrypted && !remember) sessionPassphrases.set(key.id, passphrase!)
    return { ok: true, value: { ...key } }
  }

  const revert = async (undo: (() => Promise<unknown>)[]): Promise<void> => {
    for (const step of undo.splice(0).reverse()) await step().catch(() => {})
  }

  return {
    settings: {
      get: (): Settings => settings.get(),
      /** 틀린 값이나 쓰기 실패면 지금 값이 그대로 돌아온다 */
      async update(patch: unknown): Promise<Settings> {
        await change(async () => {
          await settings.update(patch)
          return done
        })
        return settings.get()
      },
      async importLegacy(text: unknown): Promise<void> {
        await change(async () => {
          await settings.importLegacy(text)
          return done
        })
      }
    },

    servers: {
      list: listServers,
      save: (draft: ServerDraft) => change(() => saveServer(draft)),
      move: (id: string, groupId: string, order: number) =>
        changeServers((data) => rules.moveServer(data, id, groupId, order)),
      remove: (id: string): Promise<Result<void>> =>
        change(async () => {
          const next = structuredClone(servers.data)
          const server = next.servers.find((s) => s.id === id)
          const error = rules.removeServer(next, id)
          if (error) return error
          // 비밀번호를 먼저 지운다. 서버가 없어졌는데 비밀번호가 남지 않게
          if (server?.auth.kind === 'password') await secrets.remove([`server:${id}`])
          await servers.save(next)
          return done
        })
    },

    groups: {
      list: (): ServerGroup[] => structuredClone(servers.data.groups),
      create: (name: string): Promise<Result<ServerGroup>> =>
        change(async () => {
          const next = structuredClone(servers.data)
          const result = rules.createGroup(next, name, randomUUID())
          if (!result.ok) return result
          await servers.save(next)
          return { ok: true, value: structuredClone(result.value) }
        }),
      rename: (id: string, name: string) => changeServers((data) => rules.renameGroup(data, id, name)),
      remove: (id: string) => changeServers((data) => rules.removeGroup(data, id)),
      setCollapsed: (id: string, collapsed: boolean) =>
        changeServers((data) => rules.setCollapsed(data, id, collapsed))
    },

    keys: {
      list: listKeys,
      async inspect(path: string): Promise<Result<KeyInspection>> {
        const result = await inspectKey(path, home)
        if (!result.ok) return result
        const { absolute: _absolute, ...inspection } = result.value
        return { ok: true, value: inspection }
      },
      add: (input: KeyInput) => change(() => addKey(input))
    },

    usage(): DataUsage {
      return {
        monitoringBytes: 0,
        commandCount: 0,
        passwordCount: servers.data.servers.filter((s) => secrets.has(`server:${s.id}`)).length,
        passphraseCount: keys.data.keys.filter((k) => secrets.has(`key:${k.id}`)).length
      }
    },

    clearSecrets: (): Promise<Result<void>> =>
      change(async () => {
        await secrets.clear()
        sessionPassphrases.clear()
        if (keys.data.keys.some((k) => k.passphrase === 'keychain')) {
          await keys.save({
            keys: keys.data.keys.map((k) => (k.passphrase === 'keychain' ? { ...k, passphrase: 'session' } : k))
          })
        }
        return done
      }),

    /** 쓰던 것이 있는지 */
    get busy(): boolean {
      return queue.busy
    },
    idle: (): Promise<void> => queue.idle()
  }
}

export type DataService = ReturnType<typeof createData>
