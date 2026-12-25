// 서버 추가의 연결 확인. 입력 자리를 대신한다
import { useData } from '../../stores/data'
import type { CheckStep } from '../../../../shared/models'
import { DraftCheck } from '../check/DraftCheck'
import { authLabel } from './authLabel'
import { editInput, forgetTrust, groupOf, manualDraft, saveManual, startCheck, trustHost, useAdd } from './store'

/** "확인 없이 저장"했을 때 목록에 보일 상태. main의 판단과 같게 */
const savedAs = (failed: CheckStep): string =>
  failed.reason === 'tailscale-off' ? 'Tailscale 꺼짐' : failed.id === 'auth' && !failed.down ? '인증 실패' : '응답 없음'

const failedNote = (failed: CheckStep): string =>
  `확인 없이 저장하면 목록에 "${savedAs(failed)}"${savedAs(failed) === '인증 실패' ? '로' : '으로'} 들어가요`

export function CheckPanel() {
  const check = useAdd((s) => s.manual.check)
  const saving = useAdd((s) => s.manual.saving)
  const saveError = useAdd((s) => s.manual.saveError)
  const keys = useData((s) => s.keys)
  const groups = useData((s) => s.groups)
  const draft = check?.draft ?? manualDraft()

  return (
    <DraftCheck
      draft={draft}
      check={check}
      groupName={groups.find((g) => g.id === groupOf(draft.groupId))?.name}
      authText={authLabel(draft.auth, keys)}
      saving={saving}
      saveError={saveError}
      onBack={editInput}
      onTrust={trustHost}
      onCancel={forgetTrust}
      onRetry={() => void startCheck()}
      onSaveAnyway={(id) => void saveManual(id)}
      failedNote={failedNote}
    />
  )
}
