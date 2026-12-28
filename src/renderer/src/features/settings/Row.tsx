// 설정 한 줄. 이름과 설명, 오른쪽에 조작 칸
import { Lock } from 'lucide-react'
import { useId, useRef, type ReactNode } from 'react'
import { type DeepPartial, type Settings } from '../../../../shared/models'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { NumberInput } from '../../components/ui/NumberInput'
import { OffReason } from '../../components/ui/OffReason'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Select } from '../../components/ui/Select'
import { Switch } from '../../components/ui/Switch'
import { changeSettings } from '../../stores/data'
import { useUi } from '../../stores/ui'
import { api, features } from '../../api'
import { NOT_YET, text, type Context, type Control, type Item, type SettingKey } from './items'
import { isOff } from './off'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'

export type ButtonAction = NonNullable<Extract<Control, { kind: 'button' }>['action']>

function read(settings: Settings, key: SettingKey): unknown {
  const [group, name] = key.split('.') as [keyof Settings, string]
  return (settings[group] as unknown as Record<string, unknown>)[name]
}

function write(key: SettingKey, value: unknown): void {
  const [group, name] = key.split('.') as [string, string]
  // 창이 좁으면 저장한 값과 따로 여닫으니, 지금 패널도 같이 맞춘다
  if (key === 'general.rightPanel' && useUi.getState().narrow) useUi.setState({ narrowRight: Boolean(value) })
  changeSettings(() => ({ [group]: { [name]: value } }) as DeepPartial<Settings>)
}

/** "바꾼 값" 옆에 적는 기본값. 기본값과 같으면 null */
function changedFrom(control: Control, settings: Settings): { key: SettingKey; value: unknown; label: string } | null {
  if (control.kind !== 'switch' && control.kind !== 'number' && control.kind !== 'select' && control.kind !== 'folder') return null
  // 쓰지 않는 값이라 바뀌었다고도, 되돌리라고도 하지 않는다
  if (control.kind === 'switch' && control.unavailable) return null
  const { key } = control
  const value = read(DEFAULT_SETTINGS, key)
  if (read(settings, key) === value) return null
  const label =
    control.kind === 'switch'
      ? value
        ? '켬'
        : '끔'
      : control.kind === 'number'
        ? `${String(value)}${control.baseUnit ?? control.unit}`
        : control.kind === 'folder'
          ? String(value)
          : (control.options.find((o) => o.value === String(value))?.label ?? String(value))
  return { key, value, label }
}

/** 경로는 고정폭 글꼴로 */
const withPath = (value: string): ReactNode =>
  value
    .split(/(~\/[\w./-]+)/)
    .map((part, i) => (part.startsWith('~/') ? <code key={i} className="text-code">{part}</code> : part))

export function Row({
  item,
  context,
  onAction
}: {
  item: Item
  context: Context
  onAction: (action: ButtonAction) => void
}) {
  const id = useId()
  const controlRef = useRef<HTMLDivElement>(null)
  const name = text(item.name, context)
  const description = text(item.description, context)
  // 꺼진 설정은 되돌릴 수도 없다
  const changed = isOff(item, features) ? null : changedFrom(item.control, context.settings)

  const revert = (): void => {
    if (!changed) return
    write(changed.key, changed.value)
    // 버튼이 사라지니 그 항목의 칸으로
    controlRef.current?.querySelector<HTMLElement>('input, button')?.focus()
  }

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-4.5 py-3.5">
      <div className="flex min-w-0 flex-1 basis-70 flex-col gap-0.5">
        <span className="text-body-strong">{name}</span>
        {description && (
          <span id={id} className="text-small break-words text-ink-muted">
            {withPath(description)}
          </span>
        )}
        {changed && (
          <span className="mt-1 flex flex-wrap items-center gap-2 text-small text-accent-ink">
            바꾼 값 · 기본값 {changed.label}
            <Button size="sm" aria-label={`${name} 되돌리기`} onClick={revert}>
              되돌리기
            </Button>
          </span>
        )}
      </div>
      <div ref={controlRef} className="flex flex-none items-center gap-2" aria-describedby={description ? id : undefined}>
        <RowControl item={item} name={name} context={context} onAction={onAction} />
      </div>
    </div>
  )
}

function RowControl({
  item,
  name,
  context,
  onAction
}: {
  item: Item
  name: string
  context: Context
  onAction: (action: ButtonAction) => void
}) {
  const { control } = item
  const { settings } = context
  // 저장한 값은 그대로 보이고 조절만 끈다. 까닭은 분류나 묶음의 한 줄에
  const off = isOff(item, features)
  switch (control.kind) {
    case 'theme':
      return (
        <SegmentedControl
          label={name}
          value={settings.general.theme ?? 'dark'}
          onValueChange={(value) => write(control.key, value)}
          options={[
            { value: 'dark', label: '다크' },
            { value: 'light', label: '라이트' }
          ]}
        />
      )
    case 'switch': {
      // 혼자만 다른 기능을 기다리는 설정은 묶음에 적을 한 줄이 없어서 말풍선으로
      const reason = control.unavailable ?? (off && item.needs ? NOT_YET : undefined)
      return (
        <OffReason reason={reason}>
          <Switch
            label={name}
            checked={!control.unavailable && Boolean(read(settings, control.key))}
            disabled={off && !reason}
            onCheckedChange={(value) => write(control.key, value)}
          />
        </OffReason>
      )
    }
    case 'number': {
      const unit = control.baseUnit ?? control.unit
      return (
        <NumberInput
          label={name}
          hideLabel
          className="items-end"
          value={Number(read(settings, control.key))}
          min={control.min}
          max={control.max}
          disabled={off}
          unit={control.unit}
          rangeError={`${control.min}${unit}에서 ${control.max}${unit} 사이로 적어주세요`}
          onCommit={(value) => write(control.key, value)}
        />
      )
    }
    case 'select': {
      const numeric = typeof read(DEFAULT_SETTINGS, control.key) === 'number'
      return (
        <Select
          label={name}
          hideLabel
          className="w-50"
          value={String(read(settings, control.key))}
          disabled={off || control.disabled}
          onValueChange={(value) => write(control.key, numeric ? Number(value) : value)}
          options={control.options}
        />
      )
    }
    case 'button': {
      // 지운 뒤에도 포커스가 남게, 지울 것이 없을 때는 모양과 동작만 끈다
      const empty = control.empty?.(context) ?? false
      return (
        <OffReason reason={off || !control.action ? NOT_YET : undefined}>
          <Button
            size="sm"
            variant={control.variant}
            aria-label={`${name} ${control.label}`}
            aria-disabled={empty || undefined}
            className={cx(empty && 'cursor-not-allowed opacity-45')}
            onClick={() => !empty && !off && control.action && onAction(control.action)}
          >
            {control.label}
          </Button>
        </OffReason>
      )
    }
    case 'folder':
      return (
        <Button size="sm" aria-label={`${name} 바꾸기`} disabled={off} onClick={() => void api.transfers.pickFolder()}>
          바꾸기
        </Button>
      )
    case 'always':
      return (
        <span className="flex items-center gap-1.5 text-small text-ink-muted">
          <Lock className="size-3" />
          항상 물어요
        </span>
      )
    case 'block':
      return null
  }
}
