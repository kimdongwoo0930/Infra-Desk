// 이 컴퓨터의 네트워크. main에는 바뀜을 알리는 이벤트가 없어서 물어본다
import { net } from 'electron'

/** false면 네트워크가 아예 없다. true가 인터넷이 된다는 뜻은 아니다 */
export const isOnline = (): boolean => net.isOnline()
