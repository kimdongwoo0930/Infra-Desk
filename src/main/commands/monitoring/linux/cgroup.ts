// pid의 systemd 유닛이 적힌 cgroup 줄을 찍는 조각. 프로그램 이름을 보이는 곳이 같이 쓴다. 결과는 monitoring/programs/unit.ts가 읽는다

/** 셸의 $pid를 보고 "g pid 줄"을 찍는다. at은 따옴표를 씌운 /proc */
export const printCgroup = (at: string): string =>
  `[ -r ${at}/$pid/cgroup ] && while IFS= read -r l; do case $l in 0::*|*:name=systemd:*) printf "g %s %.300s\\n" "$pid" "$l"; break;; esac; done < ${at}/$pid/cgroup`
