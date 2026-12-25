// Windows의 tailscale 자리. `%ProgramFiles%` 아래

type Env = Record<string, string | undefined>
type Join = (...parts: string[]) => string

const folder = (env: Env): string => env['ProgramFiles'] || 'C:\\Program Files'

export const candidates = (env: Env, join: Join): readonly string[] => [join(folder(env), 'Tailscale', 'tailscale.exe')]

export const app = (env: Env, join: Join): string | null => join(folder(env), 'Tailscale', 'tailscale-ipn.exe')

/** `sudo tailscale up`이 없다 */
export const upCommand: string | undefined = undefined
