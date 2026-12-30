// 리눅스의 여러 줄 글(runScript, root)에 쓰는 머리말
import { END, START } from './frame'

export const scriptOf = (lines: readonly string[]): string => [...START, ...lines, `echo ${END}`].join('\n') + '\n'
