// inspect 한 줄의 견본. 칸의 이름은 commands/containers/common/list.ts의 FIELDS
export const ID = (n: number): string => n.toString(16).padStart(64, '0')

export const line = (n: number, over: Record<string, unknown> = {}): string =>
  `c ${JSON.stringify({
    id: ID(n),
    name: `/app-${n}`,
    image: 'nginx:1.27',
    state: 'running',
    health: null,
    exit: 0,
    oom: false,
    created: '2026-12-30T01:02:03.123456789Z',
    started: '2026-12-31T01:02:03.5Z',
    finished: '0001-01-01T00:00:00Z',
    restarts: 0,
    policy: 'unless-stopped',
    mode: 'bridge',
    networks: ['bridge', null],
    ports: {},
    mounts: [null],
    project: null,
    service: null,
    dir: null,
    files: null,
    depends: null,
    oneoff: null,
    hash: null,
    version: null,
    ...over
  })}`

export const answer = (...lines: string[]): string => ['login banner', '@@infradesk:begin', ...lines, '@@infradesk:end', ''].join('\n')
