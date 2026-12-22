// 1단계의 색·글자·모서리 견본. Tailwind가 찾을 수 있게 클래스 이름을 그대로 적는다
const colors = [
  'bg-bg', 'bg-surface', 'bg-surface-input', 'bg-surface-sunken', 'bg-surface-hover',
  'bg-surface-selected', 'bg-line', 'bg-line-control', 'bg-line-pop', 'bg-ink', 'bg-ink-secondary',
  'bg-ink-muted', 'bg-accent', 'bg-accent-ink', 'bg-accent-soft', 'bg-on-accent', 'bg-primary',
  'bg-on-primary', 'bg-success', 'bg-success-soft', 'bg-warning', 'bg-warning-soft', 'bg-danger',
  'bg-danger-soft', 'bg-on-danger', 'bg-overlay', 'bg-chart-1', 'bg-chart-2', 'bg-control-off'
]

const textStyles = [
  { className: 'text-title', sample: 'discord-bot' },
  { className: 'text-heading', sample: '컨테이너' },
  { className: 'text-body', sample: '서버를 한 화면에서 관리해요' },
  { className: 'text-body-strong', sample: 'SSH 연결' },
  { className: 'text-small', sample: '14일째 실행' },
  { className: 'text-label', sample: '이름 · 이미지 · 상태' },
  { className: 'text-caption', sample: 'OCI · 3' },
  { className: 'text-code', sample: '/home/ubuntu/app 0O1lI' },
  { className: 'text-terminal', sample: 'ubuntu@discord-bot:~$ docker ps' }
]

const shapes = ['rounded-sm', 'rounded-md', 'rounded-lg', 'rounded-full', 'rounded-lg shadow-pop', 'rounded-lg shadow-dialog']

export function Tokens() {
  return (
    <>
      <ul className="grid grid-cols-6 gap-3">
        {colors.map((color) => (
          <li key={color} className="space-y-1">
            <div className={`h-10 rounded-md border border-line-control ${color}`} />
            <div className="text-code text-ink-muted">{color.slice(3)}</div>
          </li>
        ))}
      </ul>
      <ul className="space-y-2 rounded-lg border border-line bg-surface p-4">
        {textStyles.map(({ className, sample }) => (
          <li key={className} className="flex items-baseline gap-4">
            <span className="w-32 flex-none text-code text-ink-muted">{className.slice(5)}</span>
            <span className={className}>{sample}</span>
          </li>
        ))}
      </ul>
      <ul className="flex flex-wrap gap-6">
        {shapes.map((shape) => (
          <li key={shape} className={`flex h-16 w-40 items-center justify-center border border-line bg-surface text-code text-ink-secondary ${shape}`}>
            {shape.split(' ').at(-1)}
          </li>
        ))}
      </ul>
    </>
  )
}
