// 부품 모아 보기 (개발 실행에서만). 문구와 값은 design/screens의 것
import {
  Check, Copy, Download, File, FolderOpen, KeyRound, Lock, PenLine, Plus, RefreshCw, Settings, Terminal,
  Trash2, TrendingUp, X, Box
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { keyText, osText } from '../lib/osText'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Card } from '../components/ui/Card'
import { Checkbox } from '../components/ui/Checkbox'
import { ConfirmDialog } from '../components/ui/ConfirmDialog'
import { ContextMenu } from '../components/ui/ContextMenu'
import { TailscaleIcon } from '../components/ui/icons'
import { EmptyState } from '../components/ui/EmptyState'
import { IconButton } from '../components/ui/IconButton'
import { Menu } from '../components/ui/Menu'
import type { MenuEntry } from '../components/ui/menuEntries'
import { Modal } from '../components/ui/Modal'
import { NumberInput } from '../components/ui/NumberInput'
import { PasswordInput } from '../components/ui/PasswordInput'
import { SegmentedControl } from '../components/ui/SegmentedControl'
import { Select } from '../components/ui/Select'
import { Skeleton } from '../components/ui/Skeleton'
import { Sparkline } from '../components/ui/Sparkline'
import { StatusDot } from '../components/ui/StatusDot'
import { Switch } from '../components/ui/Switch'
import { Table } from '../components/ui/Table'
import { TextInput } from '../components/ui/TextInput'
import { ToastStack, useToasts, type ToastData } from '../components/ui/Toast'
import { UsageBar } from '../components/ui/UsageBar'
import { Tokens } from './Tokens'

const longName = 'production-discord-bot-worker-ap-northeast-2-arm64-backup-01'
const longPath = '/home/ubuntu/app/services/discord-bot/releases/2026-12-22/logs/archive/bot-error.log'

const groupOptions = [
  { value: 'home', label: '집' },
  { value: 'oci', label: 'OCI' },
  { value: 'long', label: longName }
]

const toastSamples: Record<string, Omit<ToastData, 'id'>> = {
  정보: { tone: 'info', title: '새 버전 1.0.4가 나왔어요', body: '업데이트해도 하던 작업은 끊기지 않아요', icon: <Download />, actions: [{ label: '업데이트', onClick: () => {} }] },
  성공: { tone: 'success', title: 'oci-db를 추가했어요', body: 'OCI 그룹에 넣었어요 · 연결 확인 5단계 통과' },
  주의: { tone: 'warning', title: 'oci-db에 로그인하지 못했어요', body: '서버는 켜져 있어요 · 키를 확인해 주세요', icon: <Lock /> },
  오류: { tone: 'error', title: `${longName}에 연결할 수 없어요`, body: '22번 포트가 응답하지 않아요. 방화벽을 확인해 주세요.' },
  '응답 없음': { tone: 'neutral', title: 'batch-worker가 응답하지 않아요', body: '14:20부터 · 다시 연결되면 알려드릴게요' }
}

const cpu = Array.from({ length: 60 }, (_, i) => 14 + Math.sin(i / 4) * 4 + (i === 40 ? 40 : 0))
const gaps = cpu.map((v, i) => (i > 18 && i < 30 ? null : v + 20))

export default function Gallery({ onClose }: { onClose: () => void }) {
  const [log, setLog] = useState('')
  const [name, setName] = useState('oci-db')
  const [checks, setChecks] = useState({ a1: true, a2: false })
  const [group, setGroup] = useState('oci')
  const [source, setSource] = useState<'manual' | 'config' | 'tailscale'>('manual')
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [on, setOn] = useState(true)
  const [off, setOff] = useState(false)
  const [timeout, setTimeoutSec] = useState(10)
  const [confirm, setConfirm] = useState<'terminal' | 'delete' | 'remove' | null>(null)
  const [keyOpen, setKeyOpen] = useState(false)
  const [savePass, setSavePass] = useState(false)
  const { toasts, push, dismiss } = useToasts()

  const say = (text: string) => () => setLog(text)
  const menu: MenuEntry[] = [
    { type: 'item', label: '터미널 열기', icon: <Terminal />, shortcut: keyText('newTerminal'), onSelect: say('터미널 열기') },
    { type: 'separator' },
    { type: 'item', label: '편집', icon: <PenLine />, shortcut: keyText('editServer'), onSelect: say('편집') },
    {
      type: 'sub',
      label: '그룹 옮기기',
      icon: <FolderOpen />,
      entries: [
        { type: 'item', label: '집', onSelect: say('집으로') },
        { type: 'item', label: 'OCI', checked: true, onSelect: say('OCI로') },
        { type: 'separator' },
        { type: 'item', label: '새 그룹으로…', icon: <Plus />, onSelect: say('새 그룹') }
      ]
    },
    { type: 'item', label: '주소 복사', icon: <Copy />, onSelect: say('주소 복사') },
    { type: 'item', label: '에이전트', icon: <Box />, shortcut: '나중에', disabled: true, onSelect: say('에이전트') },
    { type: 'separator' },
    { type: 'item', label: '목록에서 삭제', icon: <Trash2 />, danger: true, onSelect: () => setConfirm('remove') }
  ]

  const closeConfirm = (result: string) => () => {
    setLog(result)
    setConfirm(null)
  }

  return (
    <div className="mx-auto max-w-5xl space-y-8 pb-40">
      <div className="flex items-center justify-between">
        <h1 className="text-title">부품 모아 보기</h1>
        <Button icon={<X />} onClick={onClose}>닫기</Button>
      </div>
      <p role="status" className="text-small text-ink-muted">마지막 동작: {log || '없음'}</p>

      <Section title="버튼">
        {(['md', 'sm'] as const).map((size) => (
          <Row key={size}>
            <Button size={size} variant="primary" icon={<Check />}>연결 확인 후 저장</Button>
            <Button size={size}>확인 없이 저장</Button>
            <Button size={size} variant="ghost" icon={<RefreshCw />}>다시 읽기</Button>
            <Button size={size} variant="danger">영구 삭제</Button>
            <Button size={size} variant="danger-outline" icon={<Trash2 />}>목록에서 삭제</Button>
            <IconButton size={size} label="설정" icon={<Settings />} />
            <IconButton size={size} variant="secondary" label="서버 추가" icon={<Plus />} />
          </Row>
        ))}
        <Row>
          <Button variant="primary" disabled>터미널 열기</Button>
          <Button disabled>취소</Button>
          <Button variant="ghost" disabled>더 보기</Button>
          <Button variant="danger-outline" disabled>모두 지우기</Button>
          <IconButton label="새로고침" icon={<RefreshCw />} disabled />
        </Row>
      </Section>

      <Section title="입력칸">
        <div className="grid grid-cols-3 items-start gap-4">
          <TextInput label="서버 이름" value={name} onChange={(e) => setName(e.target.value)} hint="왼쪽 목록에 보이는 이름이에요" error={name.trim() ? undefined : '서버 이름을 넣어주세요'} />
          <TextInput label="주소" mono defaultValue="158.180.71.42" hint="IP, 도메인, Tailscale 이름" />
          <TextInput label="포트" mono defaultValue="70000" error="1~65535 사이 숫자를 넣어주세요" />
          <TextInput label="파일" mono defaultValue={longPath} />
          <TextInput label="사용자" placeholder="예: ubuntu" />
          <TextInput label="꺼진 칸" defaultValue="oci-db" disabled hint="저장한 뒤에는 바꿀 수 없어요" />
          <PasswordInput label="키 암호 (passphrase)" revealLabel="누르는 동안 암호 보기" defaultValue="correct-horse" />
          <NumberInput label="연결 확인 시간 제한" value={timeout} min={1} max={120} unit="초" rangeError="1~120 사이 숫자를 넣어주세요" hint={`저장된 값 ${timeout}`} onCommit={setTimeoutSec} />
          <form onSubmit={(e) => { e.preventDefault(); setLog('form 제출') }}>
            <TextInput label="Enter로 제출되는 칸" placeholder="한글 조합 확인" />
          </form>
        </div>
      </Section>

      <Section title="체크박스">
        <Row>
          <Checkbox label="켬" checked={checks.a1} onCheckedChange={(v) => setChecks({ ...checks, a1: v })} />
          <Checkbox label="끔" checked={checks.a2} onCheckedChange={(v) => setChecks({ ...checks, a2: v })} />
          <Checkbox
            label="일부 선택"
            checked={checks.a1 === checks.a2 ? checks.a1 : 'indeterminate'}
            onCheckedChange={(v) => setChecks({ a1: v, a2: v })}
          />
          <Checkbox label="꺼진 상태" checked={false} disabled onCheckedChange={() => {}} />
          <Checkbox label="꺼진 켬" checked disabled onCheckedChange={() => {}} />
          <Checkbox label={osText.savePassphrase} hint="끄면 앱을 켜 둔 동안만 기억해요" checked={savePass} onCheckedChange={setSavePass} />
        </Row>
      </Section>

      <Section title="선택 상자 · 나란히 고르기 · 스위치">
        <div className="grid grid-cols-3 items-start gap-4">
          <Select label="그룹" value={group} onValueChange={setGroup} options={groupOptions} />
          <Select label="새 버전 확인" value="6" onValueChange={() => {}} options={[{ value: '6', label: '켤 때 + 6시간마다' }]} hint="자동으로 설치하지는 않아요" />
          <Select label="꺼진 상자" value="home" onValueChange={() => {}} options={groupOptions} disabled />
        </div>
        <Row>
          <SegmentedControl
            label="가져올 곳"
            value={source}
            onValueChange={setSource}
            options={[
              { value: 'manual', label: '직접 입력', icon: <PenLine /> },
              { value: 'config', label: 'ssh config에서 가져오기', icon: <File /> },
              { value: 'tailscale', label: 'Tailscale', icon: <TailscaleIcon /> }
            ]}
          />
          <SegmentedControl label="테마" value={theme} onValueChange={setTheme} options={[{ value: 'dark', label: '다크' }, { value: 'light', label: '라이트' }]} />
        </Row>
        <Row>
          <Switch label="터미널 탭 닫기 확인" checked={on} onCheckedChange={setOn} />
          <Switch label="컨테이너 정지·재시작 확인" checked={off} onCheckedChange={setOff} />
          <Switch label="꺼진 스위치(켬)" checked disabled onCheckedChange={() => {}} />
          <Switch label="꺼진 스위치(끔)" checked={false} disabled onCheckedChange={() => {}} />
        </Row>
      </Section>

      <Section title="메뉴">
        <div className="flex items-center justify-between">
          <Menu trigger={<Button>버튼 메뉴</Button>} entries={menu} />
          <ContextMenu entries={menu}>
            <button type="button" className="rounded-md border border-dashed border-line-control px-6 py-3">
              여기를 우클릭 (키보드는 Shift+F10) · discord-bot
            </button>
          </ContextMenu>
          <Menu align="end" trigger={<IconButton variant="secondary" label="오른쪽 끝 메뉴" icon={<Plus />} />} entries={menu} />
        </div>
      </Section>

      <Section title="확인 창 · 입력 창">
        <Row>
          <Button onClick={() => setConfirm('terminal')}>일반 확인 창</Button>
          <Button onClick={() => setConfirm('delete')}>위험 확인 창</Button>
          <Button onClick={() => setKeyOpen(true)}>입력 창 (키 추가)</Button>
        </Row>
      </Section>

      <Section title="알림창">
        <Row>
          {Object.entries(toastSamples).map(([label, toast]) => (
            <Button key={label} onClick={() => push(toast)}>{label}</Button>
          ))}
          <Button onClick={() => Object.values(toastSamples).forEach(push)}>연달아 띄우기</Button>
        </Row>
      </Section>

      <Section title="배지 · 상태 점">
        <Row>
          <Badge tone="success">연결됨</Badge>
          <Badge icon={<StatusDot status="unreachable" label="응답 없음" decorative />}>응답 없음</Badge>
          <Badge tone="warning">인증 실패</Badge>
          <Badge icon={<StatusDot status="tailscale-off" label="Tailscale 꺼짐" decorative />}>Tailscale 꺼짐</Badge>
          <Badge>이미 추가됨</Badge>
          <Badge tone="danger">실패</Badge>
          <Badge tone="accent">새로 추가</Badge>
        </Row>
        <Row>
          {([['connected', '연결됨'], ['checking', '확인 중'], ['unreachable', '응답 없음'], ['tailscale-off', 'Tailscale 꺼짐'], ['auth-failed', '인증 실패']] as const).map(([status, label]) => (
            <span key={status} className="flex items-center gap-2">
              <StatusDot status={status} label={label} decorative />
              {label}
            </span>
          ))}
        </Row>
      </Section>

      <Section title="사용률 막대 · 작은 그래프">
        <div className="grid grid-cols-2 gap-x-8 gap-y-3">
          {[[42, false], [79, false], [80, false], [89, false], [90, false], [88, true]].map(([value, stale]) => (
            <div key={`${value}-${stale}`} className="space-y-1.5">
              <div className="flex justify-between text-small text-ink-secondary">
                <span className="text-code">/</span>
                <span>{stale ? '마지막 값 · ' : ''}{value as number}%</span>
              </div>
              <UsageBar label="디스크 사용률" percent={value as number} stale={stale as boolean} />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Card><p className="text-small text-ink-muted">CPU · 최근 1시간</p><p className="text-title">14%</p><Sparkline label="CPU 최근 1시간" {...spark(cpu)} /></Card>
          <Card><p className="text-small text-ink-muted">빈 구간</p><p className="text-title">34%</p><Sparkline label="빈 구간이 있는 그래프" {...spark(gaps)} /></Card>
          <Card><p className="text-small text-ink-muted">마지막 14:19 · 71%</p><p className="text-title">—</p><Sparkline label="마지막 값" {...spark(cpu)} stale /></Card>
        </div>
      </Section>

      <Section title="카드 · 표 · 빈 상태 · 고스트">
        <div className="grid grid-cols-2 gap-3">
          <Card title="디스크" sub="마운트 2개" action={<Button size="sm" variant="ghost">자세히</Button>}>/ · 19.6 GB / 46.6 GB</Card>
          <Card title={longName} sub="긴 이름">
            <p className="truncate text-code">{longPath}</p>
          </Card>
          <Card>머리 없는 카드</Card>
          <Card><EmptyState icon={<FolderOpen />} title="서버가 응답하지 않아서 파일을 볼 수 없어요" /></Card>
          <Card title="불러오는 중">
            <div className="space-y-2">
              <Skeleton className="h-2.5 w-40" />
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-2.5 w-24" />
            </div>
          </Card>
          <Card><EmptyState icon={<KeyRound />} title="아직 서버가 없어요" description="세 가지 방법으로 추가할 수 있어요" action={<Button icon={<Plus />}>서버 추가</Button>} /></Card>
        </div>
        <Table
          label="ssh config 서버"
          columns={[{ header: '', className: 'w-10' }, { header: '이름 (Host)' }, { header: '주소' }, { header: '인증' }, { header: '' }]}
          rows={[
            { id: 'a1', cells: [<Checkbox aria-label="oci-a1 선택" checked={checks.a1} onCheckedChange={(v) => setChecks({ ...checks, a1: v })} />, 'oci-a1', <span className="text-code">129.154.52.10</span>, '키 · ~/.ssh/oci_a1', null] },
            { id: 'old', cells: [<Checkbox aria-label="old-vps 선택" checked={false} onCheckedChange={() => {}} />, 'old-vps', <span className="text-code">45.32.11.8</span>, '키 · ~/.ssh/vps_rsa', <span className="whitespace-nowrap text-warning">키 파일이 없어요</span>] },
            { id: 'mac', disabled: true, cells: [<Checkbox aria-label="mac-mini 선택" checked={false} disabled onCheckedChange={() => {}} />, 'mac-mini', <span className="text-code">192.168.0.10</span>, '키 · ~/.ssh/id_ed25519', <Badge>이미 추가됨</Badge>] },
            { id: 'long', cells: [<Checkbox aria-label="긴 이름 선택" checked={false} onCheckedChange={() => {}} />, longName, <span className="text-code">{longName}.tail3f2a.ts.net</span>, `키 · ${longPath}`, null] }
          ]}
        />
      </Section>

      <Section title="색 · 글자 · 모서리">
        <Tokens />
      </Section>

      <ConfirmDialog
        open={confirm === 'terminal'}
        title="터미널 1을 닫을까요?"
        description="tmux 세션도 함께 끝나요. 실행 중인 명령은 멈춰요."
        cancelLabel="취소"
        confirmLabel="세션 끝내기"
        dontAskLabel="다음부터 묻지 않기"
        onCancel={closeConfirm('취소')}
        onConfirm={(dontAsk) => closeConfirm(`세션 끝내기 · 다음부터 묻지 않기 ${dontAsk ? '켬' : '끔'}`)()}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        tone="danger"
        title="파일 3개를 삭제할까요?"
        description="서버에는 휴지통이 없어서 바로 영구 삭제해요."
        items={[longPath, 'backups/ · 파일 128개 · 2.4 GB', '.env']}
        cancelLabel="취소"
        confirmLabel="영구 삭제"
        onCancel={closeConfirm('취소')}
        onConfirm={closeConfirm('영구 삭제')}
      />
      <ConfirmDialog
        open={confirm === 'remove'}
        tone="danger"
        title="oci-db를 목록에서 삭제할까요?"
        description="InfraDesk의 서버 목록에서만 지워요."
        items={['열린 탭 1개(편집)를 닫아요', '이 서버의 모니터링 기록(7일)을 지워요', '서버와 서버의 파일은 그대로예요']}
        cancelLabel="취소"
        confirmLabel="목록에서 삭제"
        onCancel={closeConfirm('취소')}
        onConfirm={closeConfirm('목록에서 삭제')}
      />

      <Modal
        open={keyOpen}
        onClose={() => setKeyOpen(false)}
        title="키 추가"
        actions={
          <>
            <Button onClick={() => setKeyOpen(false)}>취소</Button>
            <Button variant="primary" onClick={() => { setLog('키 추가'); setKeyOpen(false) }}>키 추가</Button>
          </>
        }
      >
        <TextInput label="파일" mono defaultValue="~/Downloads/oci-db.key" />
        <PasswordInput label="키 암호 (passphrase)" revealLabel="누르는 동안 암호 보기" />
        <Checkbox label={osText.savePassphrase} hint="끄면 앱을 켜 둔 동안만 기억해요" checked={savePass} onCheckedChange={setSavePass} />
        <Select label="그룹" value={group} onValueChange={setGroup} options={groupOptions} />
        <TextInput label="이름" defaultValue="oci-db" />
      </Modal>

      <div className="fixed right-6 bottom-6 z-30">
        <ToastStack toasts={toasts} onDismiss={dismiss} />
      </div>
      <div className="fixed bottom-2 left-2">
        <Menu trigger={<IconButton variant="secondary" size="sm" label="왼쪽 아래 메뉴" icon={<TrendingUp />} />} entries={menu} />
      </div>
    </div>
  )
}

/** 1분 간격 값. null은 기록이 없는 시간 */
function spark(values: (number | null)[]) {
  return {
    points: values.flatMap((value, i) => (value === null ? [] : [{ at: i, value, interval: 1 }])),
    from: 0,
    to: values.length - 1
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-heading">{title}</h2>
      {children}
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>
}
