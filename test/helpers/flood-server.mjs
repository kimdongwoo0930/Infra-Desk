// 명령에 글을 끝없이 쏟는 SSH 서버. 쏟는 일이 시험하는 쪽의 차례를 뺏지 않게 다른 프로세스로 띄운다
import { readFileSync } from 'node:fs'
import ssh2 from 'ssh2'

const [keyPath, password] = process.argv.slice(2)
const chunk = Buffer.alloc(32 * 1024, 'x')
const server = new ssh2.Server({ hostKeys: [readFileSync(keyPath)] }, (connection) => {
  connection.on('error', () => {})
  connection.on('authentication', (context) => (context.method === 'password' && context.password === password ? context.accept() : context.reject(['password'])))
  connection.on('session', (accept) => {
    accept().on('exec', (acceptExec) => {
      const channel = acceptExec()
      const pour = () => {
        if (channel.destroyed || !channel.writable) return
        channel.write(chunk, () => setImmediate(pour))
      }
      channel.on('error', () => {})
      pour()
    })
  })
})
server.listen(0, '127.0.0.1', () => process.stdout.write(`${server.address().port}\n`))
