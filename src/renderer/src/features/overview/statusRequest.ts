// 다른 화면(홈의 카드)에서 누른 상태 상자의 버튼. 개요로 옮긴 뒤 상자가 받아서 자기 버튼처럼 한다
import { create } from 'zustand'
import type { BoxActionId } from './statusBox'

export const useStatusRequest = create<{ pending: { serverId: string; action: BoxActionId } | null }>()(() => ({ pending: null }))
