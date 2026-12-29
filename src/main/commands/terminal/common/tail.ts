// [터미널에서 tail -f]가 셸에 넣는 글. Enter는 사용자가 누른다
import { typedQuoted } from '../../quote'

export const tailCommand = (path: string, admin: boolean): string => `${admin ? 'sudo ' : ''}tail -f ${typedQuoted(path)}`
