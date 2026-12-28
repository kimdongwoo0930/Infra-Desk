import { Power } from 'lucide-react'
import { Button } from '../../components/ui/Button'
import { Band } from '../../layout/Band'
import { stopWaiting, useQuitWait } from './store'

/** 전송이 끝나면 끄려고 기다리는 동안 */
export function QuitBand() {
  const waiting = useQuitWait((s) => s.waiting)
  if (!waiting) return null
  return (
    <Band
      icon={<Power />}
      title="전송이 끝나면 앱을 꺼요"
      detail={[`${waiting.left}개 남음`, ...(waiting.offline ? ['연결을 기다려요'] : [])].join(' · ')}
      action={
        <Button size="sm" onClick={stopWaiting}>
          그만두기
        </Button>
      }
    />
  )
}
