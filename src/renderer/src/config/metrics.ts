/** CPU에서 다른 이용자가 쓴 몫(steal)이 이것(%)을 넘으면 말풍선에 알린다 */
export const stealNoteOver = 5
/** inode를 이것(%)보다 많이 쓴 디스크는 그 줄에 알린다 */
export const inodeNoteOver = 90
/** 디스크를 기다린 몫(iowait)이 이것(%)을 넘으면 CPU 카드에 한 줄 */
export const iowaitNoteOver = 10
/** 메모리가 이것(%)보다 적으면 "거의 찼어요"라고 하지 않는다. 설정에서 선을 낮춘 경우 */
export const memoryFullPercent = 90
