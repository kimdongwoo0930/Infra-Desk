// "연결" 상자: 이름, 그룹, 주소, 포트, 사용자. 서버 추가와 편집이 같이 쓴다
import type { ReactNode } from 'react'
import { TextInput } from '../../components/ui/TextInput'
import type { BlockReason } from '../../../../shared/models'
import { nameMaxChars } from '../../../../shared/config/limits'
import type { Server } from '../../../../shared/models'
import { Panel } from './parts'
import { twinNote } from './twin'

export type ConnectionField = 'name' | 'host' | 'port' | 'user'

/** 막은 주소에서 [확인 없이 저장]이 꺼진 이유 */
export const BLOCKED_NOTES: Record<BlockReason, string> = {
  'changed-app': '전에 신뢰한 키와 달라서 막은 주소예요',
  'changed-known': 'known_hosts의 키와 달라서 막은 주소예요',
  revoked: 'known_hosts에서 취소한 키라서 막은 주소예요',
  'stored-broken': '저장된 지문의 형식이 잘못돼서 막은 주소예요',
  'changed-while-trusting': '서버의 지문이 달라져서 막은 주소예요'
}

export function ConnectionFields({
  values,
  errors,
  onChange,
  group,
  hints = {},
  notes = {},
  blocked,
  others
}: {
  values: Record<ConnectionField, string>
  errors: Partial<Record<ConnectionField, string>>
  onChange: (field: ConnectionField, value: string) => void
  /** 그룹 고르는 칸 */
  group: ReactNode
  hints?: Partial<Record<ConnectionField, string>>
  /** 칸 아래에 덧붙이는 것 */
  notes?: Partial<Record<ConnectionField | 'group', ReactNode>>
  /** 주소와 포트 아래의 한 줄 */
  blocked?: ReactNode
  /** 지금 적는 것 말고 저장한 서버들. 접속 정보가 같으면 알리기만 한다 */
  others: Server[]
}) {
  const twin = twinNote(values, others)
  return (
    <Panel title="연결">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-60" data-field="name">
          <TextInput
            label="서버 이름"
            maxLength={nameMaxChars}
            hint={hints.name}
            value={values.name}
            error={errors.name}
            onChange={(event) => onChange('name', event.target.value)}
          />
          {notes.name}
        </div>
        <div className="min-w-0 flex-1 basis-60" data-field="group">
          {group}
          {notes.group}
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-3 basis-80" data-field="host">
          <TextInput
            label="주소"
            mono
            hint={hints.host}
            value={values.host}
            error={errors.host}
            onChange={(event) => onChange('host', event.target.value)}
          />
          {notes.host}
        </div>
        <div className="min-w-0 flex-1 basis-30" data-field="port">
          <TextInput
            label="포트"
            mono
            inputMode="numeric"
            value={values.port}
            error={errors.port}
            onChange={(event) => onChange('port', event.target.value)}
          />
          {notes.port}
        </div>
      </div>
      {twin && (
        <p role="status" title={twin} className="-mt-2.5 truncate text-small text-warning">
          {twin}
        </p>
      )}
      {blocked}
      <div className="w-1/2 min-w-60" data-field="user">
        <TextInput
          label="사용자"
          mono
          value={values.user}
          error={errors.user}
          hint={hints.user}
          onChange={(event) => onChange('user', event.target.value)}
        />
        {notes.user}
      </div>
    </Panel>
  )
}
