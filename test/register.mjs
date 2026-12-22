// 앱 소스는 확장자 없이 가져온다(번들러 방식). 테스트에서는 .ts를 붙여 찾는다
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (!specifier.startsWith('.')) throw error
      for (const suffix of ['.ts', '/index.ts']) {
        try {
          return next(specifier + suffix, context)
        } catch {
          // 다음 모양을 찾는다
        }
      }
      throw error
    }
  }
})
