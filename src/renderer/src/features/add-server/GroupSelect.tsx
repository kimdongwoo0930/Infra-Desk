import { Select } from '../../components/ui/Select'
import { useData } from '../../stores/data'
import type { AddMethod } from '../../stores/ui'
import { groupOf, setGroup, useAdd } from './store'

export function GroupSelect({
  method,
  label = '그룹',
  error,
  hideLabel,
  className
}: {
  method: AddMethod
  label?: string
  error?: string
  hideLabel?: boolean
  className?: string
}) {
  const groups = useData((s) => s.groups)
  const chosen = useAdd((s) => s.groupIds[method])
  return (
    <Select
      label={label}
      error={error}
      hideLabel={hideLabel}
      className={className}
      value={groupOf(chosen)}
      onValueChange={(id) => setGroup(method, id)}
      options={groups.map((g) => ({ value: g.id, label: g.name }))}
    />
  )
}
