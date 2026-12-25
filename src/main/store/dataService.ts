// main이 가진 원본: 설정, 서버·그룹, 키 목록, 비밀값. 바꾸는 일은 한 줄로 선다. Electron을 가져오지 않는다
import { randomUUID } from 'node:crypto'
import { rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DataUsage } from '../../shared/models/app'
import type { KeyInput, KeyInspection, SshKey } from '../../shared/models/keys'
import type { Result } from '../../shared/models/result'
import type { HostKey, Server, ServerDraft, ServerGroup } from '../../shared/models/server'
import type { Settings } from '../../shared/models/settings'
import * as rules from '../../shared/rules/serverRules'
import { fail, sameName, type Failure, type ServerData } from '../../shared/rules/serverRules'
import { ensureSshDir, moveFile, setMode, sshTarget } from '../keys/fixKey'
import { fileStamp, inspectKey, type Inspected } from '../keys/inspectKey'
import { expandPath, samePath, tildify } from '../system/paths'
import { platform } from '../system/platform'
import { ensureDir, errorCode, reasonOf, type Report, type WriteText } from './jsonDoc'
import { keyDoc } from './keyData'
import { Queue } from './queue'
import { NoEncryption, SecretStore, type Cipher } from './secrets'
import { serverDoc } from './serverData'
import { SettingsStore } from './settingsStore'
import { nameMaxChars, secretMaxChars } from '../../shared/config/limits'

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

interface CheckedKey {
  name: string
  passphrase?: string
  target: string
  found: Inspected
  opened: Inspected
}

interface FreshKey {
  input: KeyInput
  checked: CheckedKey
}

/** 확인에서 로그인까지 된 키 암호 */
export interface Unlocked {
  value: string
  remember: boolean
}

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

  /** 같은 주소·포트로 저장한 서버들의 지문. 가장 최근에 신뢰한 것부터, 서버 이름과 함께 */
  const trustedKeysAt = (host: string, port: number): (NonNullable<Server['hostKey']> & { server: string })[] =>
    listServers()
      .filter((s) => s.hostKey && rules.sameAddress(s, { host, port }))
      .map((s) => ({ ...s.hostKey!, server: s.name }))
      .sort((a, b) => b.trustedAt - a.trustedAt)

  /** 알리고 실패로 돌려준다. 화면이 실패를 따로 보여주지 않는 일에 쓴다 */
  const refuse = (code: string, title: string, body: string): Failure => {
    report({ title, body })
    return fail(code, `${title}. ${body}`)
  }

  const LOCKED = 'secrets.json을 읽을 수 없어서 저장한 비밀값을 지울 수 없어요. 파일 문제를 고친 뒤 앱을 다시 켜 주세요'

  /** 저장한 비밀값의 개수. 주인 없는 것도 센다. 켤 때 알아서 지우지 않고 [모두 지우기]로만 지운다 */
  const secretCounts = (): { passwords: number; passphrases: number } => {
    const ids = secrets.ids()
    return {
      passwords: ids.filter((id) => id.startsWith('server:')).length,
      passphrases: ids.filter((id) => id.startsWith('key:')).length
    }
  }

  // 읽지 못한 설정 파일을 옮겼으면 기본값을 바로 적는다. 다음에 켤 때 처음 켜는 것처럼 보이지 않게
  if (settings.needsWrite) void change(async () => (await settings.persist(), done))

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

  /** 그 파일을 이미 키 목록에 넣었으면 그 키 */
  function keyAt(written: string) {
    const wanted = expandPath(written.trim(), home)
    return wanted ? keys.data.keys.find((k) => samePath(expandPath(k.path, home) ?? '', wanted)) : undefined
  }

  /** 가져온 키의 이름은 파일 이름. 겹치면 번호를 붙인다 */
  function freeKeyName(path: string): string {
    const file = platform().path.basename(path).replace(/[\p{Cc}\p{Cf}]/gu, '').trim()
    const base = (file || 'ssh 키').slice(0, nameMaxChars - 6)
    let name = base
    for (let n = 2; keys.data.keys.some((k) => sameName(k.name, name)); n++) name = `${base} (${n})`
    return name
  }

  /** 저장 줄 안에서만 */
  async function keepPassphrase(keyId: string, value: string, save: boolean): Promise<void> {
    sessionPassphrases.set(keyId, value)
    if (!save) return
    await secrets.set(`key:${keyId}`, value)
    await keys.save({
      keys: keys.data.keys.map((k) => (k.id === keyId ? { ...k, passphrase: 'keychain' as const } : k))
    })
  }

  async function saveServer(draft: ServerDraft, hostKey?: Server['hostKey'], fresh?: FreshKey, unlocked?: Unlocked): Promise<Result<Server>> {
    const invalid = rules.checkDraft(servers.data, draft, (id) => keys.data.keys.some((k) => k.id === id))
    if (invalid) return invalid

    const { password, auth: draftAuth, ...rest } = draft
    const id = randomUUID()
    // 확인한 뒤 저장하는 사이에 같은 주소에서 다른 지문을 신뢰했을 수 있다
    if (hostKey && trustedKeysAt(draft.host, draft.port).some((k) => k.fingerprint !== hostKey.fingerprint)) {
      return fail('host-key-changed', '전에 신뢰한 키와 달라서 저장하지 않았어요')
    }

    let auth: Server['auth']
    /** 이 저장에서 키 목록에 넣은 키. 서버를 저장하지 못하면 뺀다 */
    let added: string | undefined
    if (draftAuth.kind === 'key-path') {
      let key = keyAt(draftAuth.path)
      if (!key) {
        if (!fresh) return fail('invalid-key', '키를 골라주세요')
        const name = freeKeyName(draftAuth.path)
        const remember = fresh.input.savePassphrase && (await secrets.available())
        const saved = await saveKey({ ...fresh.input, name, savePassphrase: remember }, { ...fresh.checked, name }, new AbortController().signal)
        if (!saved.ok) return saved
        key = saved.value
        added = key.id
      } else if (unlocked) {
        await keepPassphrase(key.id, unlocked.value, unlocked.remember && (await secrets.available()))
      }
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
      viaTailscale: rest.source === 'tailscale' || rules.isTailscaleName(rest.host),
      ...(hostKey && { hostKey: { ...hostKey } })
    }
    next.servers.push(server)

    const secret = auth.kind === 'password' && password !== undefined
    try {
      if (secret) await secrets.set(`server:${id}`, password)
      await servers.save(next)
    } catch (error) {
      if (secret) await secrets.remove([`server:${id}`]).catch(() => {})
      if (added) await dropKey(added)
      throw error
    }
    return { ok: true, value: structuredClone(server) }
  }

  /** 방금 넣은 키를 되돌린다 */
  async function dropKey(id: string): Promise<void> {
    sessionPassphrases.delete(id)
    await keys.save({ keys: keys.data.keys.filter((k) => k.id !== id) }).catch(() => {})
    await secrets.remove([`key:${id}`]).catch(() => {})
  }

  /** 가져온 서버의 키. 목록에 없으면 저장 줄 밖에서 검사해 두고, 서버를 저장할 때 같이 넣는다 */
  async function saveWithKey(draft: ServerDraft & { auth: { kind: 'key-path' } }, hostKey?: Server['hostKey'], unlocked?: Unlocked): Promise<Result<Server>> {
    const { path } = draft.auth
    let fresh: FreshKey | undefined
    if (!keyAt(path)) {
      // 다른 잘못이 있으면 키를 읽기 전에 말한다
      const invalid = rules.checkDraft(servers.data, draft, () => true)
      if (invalid) return invalid
      const input: KeyInput = { path, name: freeKeyName(path), passphrase: unlocked?.value, savePassphrase: unlocked?.remember === true, fixMode: false, moveToSsh: false }
      const checked = await checkNewKey(input, new AbortController().signal, true)
      // 그사이 다른 저장이 넣었으면 그것을 쓴다
      if (checked.ok) fresh = { input, checked: checked.value }
      else if (!keyAt(path)) return checked
    }
    return change(() => saveServer(draft, hostKey, fresh, unlocked))
  }

  /** 푸는 중인 키 추가. 창이 닫히거나 창에서 취소하면 그만둔다 */
  const adding = new Map<number, AbortController>()
  const cancelAdd = (owner: number): void => adding.get(owner)?.abort()

  const CANCELLED_ADD = (): Failure => fail('cancelled', '키 추가를 취소했어요')

  /** 암호를 푸는 동안 다른 저장이 기다리지 않게, 검사는 저장 줄 밖에서 한다 */
  async function addKey(input: KeyInput, owner: number): Promise<Result<SshKey>> {
    cancelAdd(owner)
    const controller = new AbortController()
    adding.set(owner, controller)
    try {
      const checked = await checkNewKey(input, controller.signal)
      if (controller.signal.aborted) return CANCELLED_ADD()
      if (!checked.ok) return checked
      return await change(async () => (controller.signal.aborted ? CANCELLED_ADD() : saveKey(input, checked.value, controller.signal)))
    } finally {
      if (adding.get(owner) === controller) adding.delete(owner)
    }
  }

  /** 이름과 자리가 겹치는지. 검사할 때와 저장할 때 두 번 본다 */
  function keyTaken(name: string, paths: string[]): Failure | undefined {
    if (keys.data.keys.some((k) => sameName(k.name, name))) return fail('duplicate-name', '같은 이름의 키가 있어요')
    if (keys.data.keys.some((k) => paths.some((path) => samePath(expandPath(k.path, home) ?? '', path)))) {
      return fail('duplicate-path', '이미 추가한 키 파일이에요')
    }
    return undefined
  }

  async function checkNewKey(
    input: KeyInput,
    signal: AbortSignal,
    /** 암호를 모르는 채로 넣어도 된다. 연결할 때 묻는다 */
    allowLocked = false
  ): Promise<Result<CheckedKey>> {
    const passphrase = input.passphrase && input.passphrase.length <= secretMaxChars ? input.passphrase : undefined
    let inspected = await inspectKey(input.path, home)
    if (!inspected.ok) return inspected
    const found = inspected.value

    const name = input.name.trim()
    if (!name) return fail('invalid-name', '이름을 넣어주세요')
    if (name.length > nameMaxChars) return fail('invalid-name', `이름은 ${nameMaxChars}자까지예요`)
    if (input.moveToSsh && !found.inDownloads) {
      return fail('not-downloads', '다운로드 폴더에 있는 키만 옮겨요')
    }
    const target = input.moveToSsh ? sshTarget(found.absolute, home) : found.absolute
    const taken = keyTaken(name, [found.absolute, target])
    if (taken) return taken

    if (found.encrypted && (passphrase || !allowLocked)) {
      if (!passphrase) return fail('passphrase-required', '키 암호를 넣어주세요')
      // 진짜로 풀어 봐야 맞는지 안다
      inspected = await inspectKey(input.path, home, passphrase, signal)
      if (!inspected.ok) return inspected
    }
    return { ok: true, value: { name, passphrase, target, found, opened: inspected.value } }
  }

  async function saveKey(
    input: KeyInput,
    { name, passphrase, target, found, opened }: CheckedKey,
    signal: AbortSignal
  ): Promise<Result<SshKey>> {
    const taken = keyTaken(name, [found.absolute, target])
    if (taken) return taken
    // 푸는 사이에 다른 파일로 바뀌었으면 검사한 것이 아니다
    const now = await stat(found.absolute, { bigint: true })
      .then(fileStamp)
      .catch(() => undefined)
    if (now !== opened.stamp || found.stamp !== opened.stamp) {
      return fail('key-changed', '확인하는 사이에 키 파일이 바뀌었어요. 다시 해 주세요')
    }
    // 파일을 옮기거나 고치기 전에
    if (signal.aborted) return CANCELLED_ADD()
    const move = input.moveToSsh
    const { type, fingerprint, encrypted, mode, link } = opened

    const fixMode = input.fixMode && found.tooOpen
    if ((fixMode || move) && link) {
      return fail('link', '바로 가기(링크) 파일이라 권한을 고치거나 옮기지 않아요')
    }
    const remember = encrypted && input.savePassphrase && passphrase !== undefined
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
      let file = { dev: found.dev, ino: found.ino }
      if (move) {
        let made = false
        try {
          made = await ensureSshDir(home)
          if (made) undo.push(() => rmdir(join(home, '.ssh')))
          file = await moveFile(found.absolute, target, file)
        } catch (error) {
          await revert(undo)
          if (errorCode(error) === 'EEXIST') {
            return fail('move-exists', '~/.ssh에 같은 이름의 파일이 있어요. 덮어쓰지 않았어요')
          }
          if (errorCode(error) === 'EKEPT') {
            return fail(
              'move-failed',
              '옮기는 중에 원래 파일이 없어지거나 바뀌었어요. ~/.ssh에 새로 만든 파일은 남겨 뒀어요'
            )
          }
          return fail('move-failed', `옮기지 못했어요. ${reasonOf(error)}`)
        }
        const moved = file
        undo.push(() => moveFile(target, found.absolute, moved))
      }
      if (fixMode) {
        const fixed = file
        try {
          await setMode(target, 0o600, fixed)
        } catch (error) {
          await revert(undo)
          return fail('mode-failed', `권한을 고치지 못했어요. ${reasonOf(error)}`)
        }
        undo.push(() => setMode(target, parseInt(mode!, 8), fixed))
      }
      if (remember) {
        await secrets.set(`key:${key.id}`, passphrase!)
        undo.push(() => secrets.remove([`key:${key.id}`]))
      }
      // 목록을 쓰기 시작하면 끝난 것이다. 그 앞에서 그만뒀으면 한 일을 되돌린다
      if (signal.aborted) {
        await revert(undo)
        return CANCELLED_ADD()
      }
      await keys.save({ keys: [...keys.data.keys, key] })
    } catch (error) {
      await revert(undo)
      throw error
    }
    if (encrypted && !remember && passphrase) sessionPassphrases.set(key.id, passphrase)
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
      /** 화면이 옛 설정을 치워도 되면 true */
      async importLegacy(text: unknown): Promise<boolean> {
        const result = await change(async () => ({ ok: true, value: await settings.importLegacy(text) }))
        return result.ok && result.value
      }
    },

    servers: {
      list: listServers,
      get: (id: string): Server | undefined => listServers().find((s) => s.id === id),
      trustedKeysAt,
      /** hostKey는 main이 확인한 것만. 화면에서 온 값을 넘기지 않는다 */
      /** unlocked는 키 경로로 온 서버를 확인하면서 물은 키 암호 */
      save: (draft: ServerDraft, hostKey?: Server['hostKey'], unlocked?: Unlocked) =>
        draft.auth.kind === 'key-path'
          ? saveWithKey({ ...draft, auth: draft.auth }, hostKey, unlocked)
          : change(() => saveServer(draft, hostKey)),
      /** 그 파일의 키가 목록에 있으면 그 id */
      keyIdAt: (path: string): string | undefined => keyAt(path)?.id,
      /** 확인에서 통과한 지문. 같은 지문이면 아무것도 쓰지 않는다. 바꿨으면 true */
      setHostKey: (id: string, hostKey: HostKey): Promise<Result<boolean>> =>
        change(async () => {
          const next = structuredClone(servers.data)
          const server = next.servers.find((s) => s.id === id)
          if (!server || server.hostKey?.fingerprint === hostKey.fingerprint) return { ok: true, value: false }
          server.hostKey = { type: hostKey.type, fingerprint: hostKey.fingerprint, trustedAt: Date.now() }
          await servers.save(next)
          return { ok: true, value: true }
        }),
      move: (id: string, groupId: string, order: number) =>
        changeServers((data) => rules.moveServer(data, id, groupId, order)),
      remove: (id: string): Promise<Result<void>> =>
        change(async () => {
          const next = structuredClone(servers.data)
          const server = next.servers.find((s) => s.id === id)
          const error = rules.removeServer(next, id)
          if (error) return error
          if (server?.auth.kind === 'password' && secrets.locked) {
            return refuse('secrets-locked', '서버를 삭제하지 않았어요', LOCKED)
          }
          // 목록이 먼저다. 저장하지 못했는데 비밀번호만 사라지지 않게
          await servers.save(next)
          if (!secrets.locked) {
            try {
              await secrets.remove([`server:${id}`])
            } catch (failure) {
              report({
                title: '서버는 삭제했지만 비밀번호를 지우지 못했어요',
                body: `${reasonOf(failure)}. 설정 → 데이터 & 보안의 [모두 지우기]로 지울 수 있어요`
              })
            }
          }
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
        const { absolute: _absolute, dev: _dev, ino: _ino, stamp: _stamp, ...inspection } = result.value
        return { ok: true, value: inspection }
      },
      /** owner는 부른 창. 같은 창의 앞선 추가는 그만둔다 */
      add: (input: KeyInput, owner = 0) => addKey(input, owner),
      cancelAdd
    },

    /** main 안에서만 쓴다. 값을 화면으로 돌려주는 길은 없다 */
    secrets: {
      available: (): Promise<boolean> => secrets.available(),
      serverPassword: (id: string): Promise<string | undefined> => secrets.get(`server:${id}`),
      /** 이번 실행에 기억한 것이 저장한 것보다 새것이다 */
      passphrase: async (keyId: string): Promise<string | undefined> =>
        sessionPassphrases.get(keyId) ?? secrets.get(`key:${keyId}`),
      rememberPassword: (id: string, value: string): Promise<Result<void>> =>
        change(async () => {
          // 그사이 삭제한 서버의 비밀번호는 남기지 않는다
          if (servers.data.servers.some((s) => s.id === id && s.auth.kind === 'password')) {
            await secrets.set(`server:${id}`, value)
          }
          return done
        }),
      /** save가 아니면 앱이 켜진 동안만 */
      rememberPassphrase: (keyId: string, value: string, save: boolean): Promise<Result<void>> =>
        change(async () => {
          if (!keys.data.keys.some((k) => k.id === keyId)) return done
          await keepPassphrase(keyId, value, save)
          return done
        })
    },

    /** 명령 기록의 수는 여기서 모른다 (log/commandLog.ts) */
    usage(): DataUsage {
      const { passwords, passphrases } = secretCounts()
      return {
        monitoringBytes: 0,
        commandCount: 0,
        passwordCount: passwords,
        passphraseCount: passphrases,
        secretCopies: secrets.copies().length,
        secretsUnknown: secrets.locked
      }
    },

    clearSecrets: (): Promise<Result<void>> =>
      change(async () => {
        if (secrets.locked) return refuse('secrets-locked', '지우지 않았어요', LOCKED)
        const before = keys.data.keys
        const marked = before.some((k) => k.passphrase === 'keychain')
        if (marked) {
          try {
            await keys.save({
              keys: before.map((k) => (k.passphrase === 'keychain' ? { ...k, passphrase: 'session' } : k))
            })
          } catch (error) {
            return refuse('write-failed', '아무것도 지우지 않았어요', reasonOf(error))
          }
        }
        try {
          await secrets.clear()
        } catch (error) {
          const { passwords, passphrases } = secretCounts()
          const copies = secrets.copies().length
          const left = [
            passwords ? `비밀번호 ${passwords}개` : '',
            passphrases ? `키 암호 ${passphrases}개` : '',
            copies ? `옮겨 둔 파일 ${copies}개` : ''
          ].filter(Boolean)
          // 암호가 그대로 남았으면 키의 표시도 되돌린다
          if (marked && passphrases) await keys.save({ keys: before }).catch(() => {})
          return refuse(
            'write-failed',
            left.length ? '다 지우지 못했어요' : '지운 뒤 임시 파일을 정리하지 못했어요',
            `${left.length ? `${left.join(', ')}가 남아 있어요. ` : ''}${reasonOf(error)}`
          )
        }
        sessionPassphrases.clear()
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
