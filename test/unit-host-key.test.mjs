import assert from 'assert'
import crypto from 'crypto'
import { mock } from 'node:test'
import hostKey from '../src/hostKey.mjs'


//主機金鑰指紋之格式、解析與比對(規則R-CN-07); 期望值取自OpenSSH之ssh-keygen -lf對下列公鑰所列之指紋, 非由本套件算出
describe('unit-host-key', function() {

    //cases, [公鑰, ssh-keygen -lf所列之指紋]
    let cases = [
        ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB3Z1wk8HJ7USt1bMXc4vCxMveGYsmoaJQpN6JRZ6duH', 'SHA256:UH2yLv36dBlCbink5jY34U50kWJRi+p2eUCcjCvk91s'],
        ['ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBNyFQkFZKPDWV4FO/QZW6FahHIZt6Y+BUJULPV19sdb/gsmnia5dhAISp0eJkpO1mILS1Ng/QYS8oJQSsz5LtPM=', 'SHA256:f+qysgNdePQcsBsct9bopHEuaWEAKj3i7pCzu9t4TMg'],
    ]
    let blobOf = (pub) => Buffer.from(pub.split(' ')[1], 'base64')

    it('主機公鑰之指紋與ssh-keygen -lf所列逐字相同', function() {
        for (let [pub, fp] of cases) {
            assert.strict.deepEqual(hostKey.format(hostKey.digestOf(blobOf(pub))), fp)
        }
    })

    it('parse: 有效指紋回傳32位元組之雜湊, 等於該公鑰之雜湊', function() {
        for (let [pub, fp] of cases) {
            let d = hostKey.parse(fp)
            assert.strict.deepEqual(d.length, 32)
            assert.ok(d.equals(hostKey.digestOf(blobOf(pub))))
        }
    })

    it('isMatch: 任一相符即成立, 皆不符不成立; 逐一以等長比較(timingSafeEqual)且不因已相符而提早結束', function() {
        let [a, b] = cases.map(([, fp]) => hostKey.parse(fp))
        let c = hostKey.digestOf(Buffer.from('other'))
        let n = 0
        let real = crypto.timingSafeEqual
        mock.method(crypto, 'timingSafeEqual', (...args) => {
            n++
            return real(...args)
        })
        try {
            assert.strict.deepEqual(hostKey.isMatch([a, b, c], a), true)
            assert.strict.deepEqual(n, 3)
            assert.strict.deepEqual(hostKey.isMatch([a, b], b), true)
            assert.strict.deepEqual(hostKey.isMatch([a, b], c), false)
            assert.strict.deepEqual(n, 7)
        }
        finally {
            mock.restoreAll()
        }
    })

})
