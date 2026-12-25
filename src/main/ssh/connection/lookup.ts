// 주소 찾기. OS의 방식(dns.lookup)을 써서 /etc/hosts와 Tailscale 이름도 이 컴퓨터가 아는 대로 찾는다
import { lookup as systemDnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { abandon, isTimeout } from './abort'
import { CANCELLED, dnsFailure, INVALID_HOST, type DnsReason, type Failure } from '../check/reasons'

export interface Address {
  address: string
  family: number
}

export type Lookup = (host: string) => Promise<Address[]>

const systemLookup: Lookup = (host) => systemDnsLookup(host, { all: true })

export type Resolved = { ok: true; addresses: Address[]; detail: string } | ({ ok: false } & Failure<DnsReason>)

export interface ResolveOptions {
  /** 취소와 시간 초과 */
  signal: AbortSignal
  /** 글에 적는 시간 제한 */
  seconds: number
  lookup?: Lookup
}

export async function resolveHost(host: string, { signal, seconds, lookup = systemLookup }: ResolveOptions): Promise<Resolved> {
  if (host.startsWith('-')) return { ok: false, ...INVALID_HOST }
  const name = host.replace(/^\[(.*)\]$/, '$1')
  const family = isIP(name)
  if (family) return { ok: true, addresses: [{ address: name, family }], detail: `${name} · 바로 찾음` }

  const gaveUp = (): Resolved => ({
    ok: false,
    ...(isTimeout(signal) ? dnsFailure('ETIMEDOUT', name, seconds) : CANCELLED)
  })
  if (signal.aborted) return gaveUp()
  try {
    // dns.lookup은 멈출 수 없다. 취소되거나 시간이 지나면 기다리지 않고, 늦게 온 결과는 버린다
    const found = await abandon(lookup(name), signal)
    const addresses = found.filter((a, i) => isIP(a.address) && found.findIndex((b) => b.address === a.address) === i)
    if (addresses.length === 0) return { ok: false, ...dnsFailure('ENOTFOUND', name, seconds) }
    const more = addresses.length > 1 ? ` 외 ${addresses.length - 1}개` : ''
    return { ok: true, addresses, detail: `${addresses[0]!.address}${more} · 이름으로 찾음` }
  } catch (error) {
    if (signal.aborted) return gaveUp()
    return { ok: false, ...dnsFailure(String((error as NodeJS.ErrnoException).code), name, seconds) }
  }
}
