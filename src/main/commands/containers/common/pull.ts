// 이미지 받기. compose처럼 서버에 따로 띄워 끊겨도 끝까지 받는다. 환경은 compose를 돌릴 때와 같다
import { IMAGE_REF } from '../../../../shared/rules/imageRef'
import { shQuoted } from '../../quote'
import type { DockerPlaces } from '../places'
import { cleanWords } from './compose'
import { keepInput, newMark, say, startDetached, type Following } from './detach'
import { setup, use } from './frame'

export function pullScript(docker: string, host: string, places: DockerPlaces, image: string, root: boolean): Following {
  if (!IMAGE_REF.test(image) || image.startsWith('sha256:')) throw new TypeError('받을 수 없는 이름이에요')
  const mark = newMark()
  return {
    mark,
    script: {
      label: `이미지 받기: ${image}`,
      script:
        [
          ...setup(places),
          ...use(docker, host, places),
          ...keepInput(root),
          'home=$HOME',
          'pull() {',
          `[ -n "$d" ] || { ${say(mark, 'untrusted')}; return; }`,
          ...cleanWords(places),
          ...startDetached(places, 'pull', mark, ` pull ${shQuoted(image)}`),
          '}',
          'pull'
        ].join('\n') + '\n',
      requester: 'user',
      risk: 'change'
    }
  }
}
