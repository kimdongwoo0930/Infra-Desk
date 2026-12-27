# 시험용: 임시 HOME의 bash를 진짜 PTY에 띄우고 표준 입출력에 잇는다. 3번으로 오는 "칸 줄"은 창 크기 바꾸기
# python3 -I pty-bridge.py <cols> <rows> <home> <LANG> <iutf8: 1|0> [셸 경로. 없으면 /bin/bash] [PATH]
# iutf8은 진짜 sshd가 터미널 모드 42를 받았을 때 하는 일을 흉내 낸다
import fcntl, os, pty, select, struct, sys, termios

def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))

cols, rows, home, lang = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4]
pid, fd = pty.fork()
if pid == 0:
    resize(0, cols, rows)
    mode = termios.tcgetattr(0)
    IUTF8 = 0x4000  # 맥과 리눅스가 같다. termios 모듈에 없는 파이썬이 있다
    mode[0] = mode[0] | IUTF8 if sys.argv[5] == '1' else mode[0] & ~IUTF8
    termios.tcsetattr(0, termios.TCSANOW, mode)
    os.chdir(home)
    env = {'HOME': home, 'PATH': sys.argv[7] if len(sys.argv) > 7 else '/usr/bin:/bin:/usr/sbin:/sbin', 'TERM': 'xterm-256color', 'LANG': lang, 'PS1': 'PROMPT$ ', 'BASH_SILENCE_DEPRECATION_WARNING': '1'}
    shell = sys.argv[6] if len(sys.argv) > 6 else '/bin/bash'
    args = ['zsh', '-f', '-i'] if shell.endswith('zsh') else ['bash', '--norc', '--noprofile', '-i']
    os.execve(shell, args, env)

watch = [0, fd, 3]
while True:
    ready = select.select(watch, [], [])[0]
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        view = memoryview(data)
        while view:
            view = view[os.write(1, view):]
    if 0 in ready:
        data = os.read(0, 4096)
        if not data:
            break
        os.write(fd, data)
    if 3 in ready:
        line = os.read(3, 64).decode().split()
        if len(line) >= 2:
            resize(fd, int(line[-2]), int(line[-1]))
        else:
            watch.remove(3)
os.close(fd)
status = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
