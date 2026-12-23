import fs from 'fs'
import path from 'path'
import assert from 'assert'
import w from 'wsemi'
import { parse } from 'acorn'
import WFtp from '../src/WFtp.mjs'
import readConnOpt from '../src/readConnOpt.mjs'


//WFtp建構設定(opt)之讀取(規則R-OPT-02、R-OPT-03): 不連任何伺服器, 只測WFtp(opt)之建構與其共用讀取模組readConnOpt
//規格(跨套件規格輸入參數之檢測機制, 使用者2026-11-30裁示丙):
//  §4 V4: opt須為一般物件(原型為Object.prototype或null), 只讀其自有屬性、每鍵只取一次; undefined、null視為未給; 給了而非一般物件或判型即拋錯者,
//    讀K3例外之嚴格鍵(hostname、username、password、transportation、fdDownloadTemp)之入口拒收`invalid opt: must be a readable object`, 無嚴格鍵之鍵(port、timeLimit)視為未給;
//  §4 V4鍵層: opt為一般物件而某鍵讀取拋錯, 一般之鍵取預設、嚴格鍵拒`invalid opt.<鍵>: must be <種類>`;
//  §3 K3、§11: hostname、username、password為必須之字串、transportation與fdDownloadTemp(寫入目標之路徑)給了而無效即拒, 訊息為固定詞彙不回顯傳入值(V19、V20);
//    port、timeLimit依K3視為未給而取預設(判準同改前: port為正整數、timeLimit為數字且大於0)
//  hostFingerprint(安全類, 規則R-CN-07): 未給不驗證; 給了而無效、或連線方式不是SFTP者即拒, 不改用預設
describe('unit-conn-opt', function() {

    let fdBase = './test/_tmp/unit-conn-opt'

    //base, 有效之建構設定
    let base = { hostname: '127.0.0.1', username: 'u1', password: 'p1' }

    let msgOpt = 'invalid opt: must be a readable object'
    let msgFd = 'invalid opt.fdDownloadTemp: must be a non-empty string'
    let msgFdNul = 'invalid opt.fdDownloadTemp: must not contain a NUL character'
    let msgTr = `invalid opt.transportation: must be one of 'FTP', 'SFTP'`
    let msgStr = (k) => `invalid opt.${k}: must be a non-empty string`
    let msgFp = `invalid opt.hostFingerprint: must be an OpenSSH fingerprint ('SHA256:' and 43 base64 characters without '=') or a non-empty array of them`
    let msgFpUse = `invalid opt.hostFingerprint: must be used together with opt.transportation 'SFTP'`

    //fps, 有效之主機金鑰指紋
    let fps = ['SHA256:UH2yLv36dBlCbink5jY34U50kWJRi+p2eUCcjCvk91s', 'SHA256:f+qysgNdePQcsBsct9bopHEuaWEAKj3i7pCzu9t4TMg']

    //thrownOf, 執行f並回傳其拋出之錯誤訊息(未拋錯回null)
    let thrownOf = (f) => {
        try {
            f()
        }
        catch (err) {
            return err instanceof Error ? err.message : `non-error: ${typeof err}`
        }
        return null
    }

    //getterThrow, 以base為底, key為讀取即拋錯之存取器之opt
    let getterThrow = (key, o = base) => {
        let r = { ...o }
        Object.defineProperty(r, key, {
            enumerable: true,
            get: () => {
                throw new Error('read denied: SECRET-ERR')
            }
        })
        return r
    }

    //badValues, 給了而非有效字串之值(含包裝物件、函數、symbol、bigint)
    let badStrs = () => [
        ['空字串', ''], ['0', 0], ['false', false], ['123', 123], ['空陣列', []], ['空物件', {}], ['字串陣列', ['x']],
        ['包裝物件', new String('x')], // eslint-disable-line no-new-wrappers
        ['函數', () => {}], ['symbol', Symbol('s')], ['bigint', 10n],
    ]

    //nonPlain, 非一般物件之opt(帶有效之全部必須鍵)與不可讀者
    let nonPlain = () => {
        let Cls = class {
            constructor() {
                Object.assign(this, base)
            }
        }
        let pRevoked = Proxy.revocable({ ...base }, {})
        pRevoked.revoke()
        let pTrap = new Proxy({ ...base }, {
            getPrototypeOf: () => {
                throw new Error('proto denied')
            }
        })
        return [
            ['函數', Object.assign(() => {}, base)],
            ['陣列', Object.assign([], base)],
            ['類別實例', new Cls()],
            ['Map', Object.assign(new Map(Object.entries(base)), base)],
            ['自訂原型之物件', Object.assign(Object.create({ x: 1 }), base)],
            ['數字', 123],
            ['字串', 'abc'],
            ['布林', true],
            ['bigint', 10n],
            ['symbol', Symbol('s')],
            ['已撤銷之Proxy', pRevoked.proxy],
            ['getPrototypeOf陷阱拋錯之Proxy', pTrap],
        ]
    }

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    describe('WFtp建構: opt本身', function() {

        it('有效之一般物件(含原型為null者、Proxy包裝者)可建構FTP與SFTP, 回傳全部公開操作', function() {
            let keys = ['conn', 'quit', 'ls', 'isFile', 'isFolder', 'download', 'upload', 'syncToLocal', 'syncToRemote', 'stat', 'mkdir', 'cwd', 'pwd']
            for (let tr of ['FTP', 'SFTP', undefined, null]) {
                for (let o of [{ ...base, transportation: tr }, Object.assign(Object.create(null), base, { transportation: tr }), new Proxy({ ...base, transportation: tr }, {})]) {
                    let ftp = WFtp(o)
                    assert.strict.deepEqual(keys.filter((k) => typeof ftp[k] !== 'function'), [], `transportation=${String(tr)}`)
                }
            }
        })

        it('opt為undefined、null、{}: 視為未給, 因hostname為必須而拋`invalid opt.hostname`(非invalid opt)', function() {
            assert.strict.ok(thrownOf(() => WFtp()) === msgStr('hostname'))
            assert.strict.ok(thrownOf(() => WFtp(undefined)) === msgStr('hostname'))
            assert.strict.ok(thrownOf(() => WFtp(null)) === msgStr('hostname'))
            assert.strict.ok(thrownOf(() => WFtp({})) === msgStr('hostname'))
        })

        it('opt非一般物件(函數、陣列、類別實例、Map、自訂原型之物件、原始值)或不可讀(已撤銷之Proxy、getPrototypeOf陷阱拋錯): 即使帶有效之必須鍵亦拒收`invalid opt: must be a readable object`(V4丙), 不讀其屬性', function() {
            for (let [label, o] of nonPlain()) {
                assert.strict.ok(thrownOf(() => WFtp(o)) === msgOpt, `opt為${label}須拒收`)
            }
            //transportation寫在非一般物件上者亦不被讀(仍為拒收, 而非依其值建構)
            assert.strict.ok(thrownOf(() => WFtp(Object.assign(() => {}, { ...base, transportation: 'SFTP' }))) === msgOpt)
            assert.strict.ok(thrownOf(() => WFtp(Object.assign(() => {}, { ...base, transportation: 'X' }))) === msgOpt)
        })

        it('接線: opt經wsemi getOptReader讀取(只以自有屬性描述子取值, 不經get、has、ownKeys陷阱), 讀取之鍵集合恰為建構設定之8鍵與debug, 每鍵只取一次(WFtp與Core各取各鍵, 無重複)', function() {
            for (let tr of ['FTP', 'SFTP']) {
                let desc = []
                let other = []
                let o = new Proxy({ ...base, transportation: tr, port: 2121, timeLimit: 5000, fdDownloadTemp: './x', extra: 1 }, {
                    getOwnPropertyDescriptor: (t, k) => {
                        desc.push(String(k))
                        return Reflect.getOwnPropertyDescriptor(t, k)
                    },
                    get: (t, k, rcv) => {
                        other.push(`get:${String(k)}`)
                        return Reflect.get(t, k, rcv)
                    },
                    has: (t, k) => {
                        other.push(`has:${String(k)}`)
                        return Reflect.has(t, k)
                    },
                    ownKeys: (t) => {
                        other.push('ownKeys')
                        return Reflect.ownKeys(t)
                    },
                })
                WFtp(o)
                assert.strict.deepEqual(other, [], `${tr}: 不得經get、has、ownKeys陷阱取值`)
                let cnt = {}
                for (let k of desc) {
                    cnt[k] = (cnt[k] || 0) + 1
                }
                assert.strict.deepEqual(Object.keys(cnt).sort(), ['debug', 'fdDownloadTemp', 'hostFingerprint', 'hostname', 'password', 'port', 'timeLimit', 'transportation', 'username'], `${tr}: 讀取之鍵集合須恰為8鍵與debug(證明經wsemi讀取器), 不得讀extra`)
                for (let k of Object.keys(cnt)) {
                    if (k !== 'debug') { //debug於每個讀取器建立時讀(readConnOpt之三個函數各一個讀取器)
                        assert.strict.ok(cnt[k] === 1, `${tr}: 鍵${k}須只取一次(實際${cnt[k]})`)
                    }
                }
            }
        })

    })

    describe('WFtp建構: hostname、username、password(必須之非空字串, 嚴格鍵)', function() {

        for (let tr of ['FTP', 'SFTP']) {
            for (let key of ['hostname', 'username', 'password']) {

                it(`${tr} ${key}: 未給(undefined、null、鍵不存在)與給了而無效(空字串、非字串、包裝物件等)皆拋固定訊息, 不回顯傳入值`, function() {
                    let o0 = { ...base, transportation: tr }
                    delete o0[key]
                    assert.strict.ok(thrownOf(() => WFtp(o0)) === msgStr(key), '鍵不存在')
                    for (let [label, v] of [['undefined', undefined], ['null', null], ...badStrs()]) {
                        assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: tr, [key]: v })) === msgStr(key), `${key}=${label}`)
                    }
                    let m = thrownOf(() => WFtp({ ...base, transportation: tr, [key]: { toString: () => 'SECRET-VALUE' } }))
                    assert.strict.ok(m === msgStr(key) && !m.includes('SECRET'), '訊息不得回顯傳入值')
                })

                it(`${tr} ${key}: 讀取拋錯(存取器)拋固定訊息, 不洩漏原錯誤(V4鍵層)`, function() {
                    let m = thrownOf(() => WFtp(getterThrow(key, { ...base, transportation: tr })))
                    assert.strict.ok(m === msgStr(key), `實際${m}`)
                })

            }
        }

        it('多鍵無效時之順序同改前: transportation、hostname、username、password、fdDownloadTemp, 其後hostFingerprint', function() {
            let all = { transportation: 'X', hostname: '', username: '', password: '', fdDownloadTemp: '', hostFingerprint: '' }
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgTr)
            all.transportation = 'FTP'
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgStr('hostname'))
            all.hostname = 'h'
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgStr('username'))
            all.username = 'u'
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgStr('password'))
            all.password = 'p'
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgFd)
            all.fdDownloadTemp = './ok'
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgFpUse)
            all.transportation = 'SFTP'
            assert.strict.ok(thrownOf(() => WFtp(all)) === msgFp)
            delete all.hostFingerprint
            assert.strict.ok(thrownOf(() => WFtp(all)) === null)
        })

    })

    describe('WFtp建構: transportation(嚴格鍵; 未給取FTP)', function() {

        it('只收FTP與SFTP; 未給(undefined、null、鍵不存在)取FTP; 給了而無效(大小寫不符、空字串、非字串、讀取拋錯等)拋固定訊息', function() {
            //規格(跨套件規格輸入參數之檢測機制§4 V5, 主控2026-12-02裁定第795項): 各鍵undefined、null取預設; 給了而無效之其餘值之處置不變
            for (let v of ['FTP', 'SFTP', undefined, null]) {
                assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: v })) === null, `transportation=${String(v)}`)
            }
            assert.strict.ok(thrownOf(() => WFtp({ ...base })) === null, '鍵不存在')
            for (let v of ['ftp', 'sftp', 'Sftp', ' FTP', 'FTP ', 'FTPS', '', 0, false, 1, [], ['FTP'], {}, new String('FTP'), () => {}, Symbol('s'), 10n]) { // eslint-disable-line no-new-wrappers
                assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: v })) === msgTr, `transportation=${typeof v}`)
            }
            assert.strict.ok(thrownOf(() => WFtp(getterThrow('transportation'))) === msgTr, '讀取拋錯')
        })

        it('readTransportation之回傳: 有效者原值, 未給(undefined、null、鍵不存在)為FTP(不為SFTP), 無效拋固定訊息; 非一般物件之opt拋invalid opt', function() {
            let rt = (v) => readConnOpt.readTransportation(v)
            assert.strict.deepEqual([rt({ transportation: 'FTP' }), rt({ transportation: 'SFTP' })], ['FTP', 'SFTP'])
            for (let o of [{ transportation: undefined }, { transportation: null }, {}, undefined, null, Object.assign(Object.create(null), { transportation: null })]) {
                assert.strict.ok(rt(o) === 'FTP', `未給之輸入${JSON.stringify(o)}須取FTP`)
            }
            assert.strict.ok(thrownOf(() => rt({ transportation: 'X' })) === msgTr)
            for (let [label, o] of nonPlain()) {
                assert.strict.ok(thrownOf(() => rt(o)) === msgOpt, `opt為${label}`)
            }
        })

    })

    describe('WFtp建構: fdDownloadTemp(寫入目標, 規則R-OPT-03)', function() {

        it('給了而無效(空字串、非字串、包裝物件、含NUL、讀取拋錯)即拋固定訊息, 不改用預設; 未給(undefined、null)與有效者可建構, 建構不寫入', function() {
            let fd = `${fdBase}/fd1`
            for (let tr of ['FTP', 'SFTP']) {
                for (let [label, v] of badStrs()) {
                    assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: tr, fdDownloadTemp: v })) === msgFd, `${tr} fdDownloadTemp=${label}`)
                }
                for (let [label, v] of [['含NUL', `${fd}\0x`], ['僅NUL', '\0']]) {
                    assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: tr, fdDownloadTemp: v })) === msgFdNul, `${tr} fdDownloadTemp=${label}`)
                }
                let m = thrownOf(() => WFtp({ ...base, transportation: tr, fdDownloadTemp: 'SECRET-PATH\0x' }))
                assert.strict.ok(m === msgFdNul && !m.includes('SECRET'), '訊息不得回顯傳入值')
                assert.strict.ok(thrownOf(() => WFtp(getterThrow('fdDownloadTemp', { ...base, transportation: tr }))) === msgFd, '讀取拋錯')
                for (let v of [undefined, null, fd]) {
                    assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: tr, fdDownloadTemp: v })) === null)
                }
            }
            assert.strict.ok(!fs.existsSync(fd), '建構不得建立暫存區(首次下載時才建立)')
        })

    })

    describe('WFtp建構: hostFingerprint(嚴格鍵, 只適用於SFTP, 規則R-CN-07)', function() {

        //badFps, 給了而無效之值
        let badFps = () => {
            let s = fps[0]
            let sparse = [s]
            sparse.length = 2
            return [
                ...badStrs(),
                ['結尾帶=', `${s}=`], ['缺前綴', s.slice(7)], ['前綴大小寫不符', s.replace('SHA256', 'sha256')], ['MD5格式', 'MD5:16:27:ac:a5:76:28:2d:36:63:1b:56:4d:eb:df:a6:48'],
                ['少一字元', s.slice(0, -1)], ['多一字元', `${s}A`], ['前後空白', ` ${s}`], ['結尾換行', `${s}\n`], ['內含空白', s.replace('Lv', 'L ')], ['base64url字元', s.replace('+', '-')],
                ['末字元之多餘位元不為0', `${s.slice(0, -1)}t`], ['ssh-keygen -lf之整行', `256 ${s} no comment (ED25519)`], ['公鑰本身', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB3Z1wk8HJ7USt1bMXc4vCxMveGYsmoaJQpN6JRZ6duH'],
                ['陣列含無效者', [s, `${s}=`]], ['陣列含undefined', [s, undefined]], ['稀疏陣列', sparse], ['巢狀陣列', [[s]]], ['Set', new Set([s])], ['類陣列', { 0: s, length: 1 }],
            ]
        }

        it('SFTP: 有效之字串與非空陣列可建構; 未給(undefined、null、鍵不存在)照舊可建構', function() {
            for (let v of [fps[0], [fps[0]], fps, undefined, null]) {
                assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: 'SFTP', hostFingerprint: v })) === null, `hostFingerprint=${String(v)}`)
            }
            assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: 'SFTP' })) === null)
        })

        it('SFTP: 給了而無效即拋固定訊息, 不改用預設(不驗證), 不回顯傳入值', function() {
            for (let [label, v] of badFps()) {
                assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: 'SFTP', hostFingerprint: v })) === msgFp, `hostFingerprint為${label}`)
            }
            assert.strict.ok(thrownOf(() => WFtp(getterThrow('hostFingerprint', { ...base, transportation: 'SFTP' }))) === msgFp, '讀取拋錯')
            let bad = [fps[0]]
            Object.defineProperty(bad, 0, {
                get: () => {
                    throw new Error('SECRET-ERR')
                }
            })
            assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: 'SFTP', hostFingerprint: bad })) === msgFp, '元素讀取拋錯')
        })

        it('FTP(含未給transportation者): 給了即拒, 不論其值是否有效(該設定不會生效); 未給照舊可建構', function() {
            for (let tr of ['FTP', undefined, null]) {
                for (let v of [fps[0], fps, '', 0, false, []]) {
                    assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: tr, hostFingerprint: v })) === msgFpUse, `transportation=${String(tr)}`)
                }
                assert.strict.ok(thrownOf(() => WFtp(getterThrow('hostFingerprint', { ...base, transportation: tr }))) === msgFpUse, '讀取拋錯')
                for (let v of [undefined, null]) {
                    assert.strict.ok(thrownOf(() => WFtp({ ...base, transportation: tr, hostFingerprint: v })) === null)
                }
            }
        })

        it('readHostFingerprint之回傳: 未給為null, 給了為各指紋之雜湊(依序); 檢查之值即使用之值(陣列其後被改寫、元素第二次讀取不同者不影響)', function() {
            let rf = (v) => readConnOpt.readHostFingerprint({ hostFingerprint: v }, 'SFTP')
            let hex = (ds) => ds.map((d) => `SHA256:${d.toString('base64').replace('=', '')}`)
            assert.strict.deepEqual([rf(undefined), rf(null), readConnOpt.readHostFingerprint(undefined, 'SFTP'), readConnOpt.readHostFingerprint({}, 'FTP')], [null, null, null, null])
            assert.strict.deepEqual(hex(rf(fps[0])), [fps[0]])
            assert.strict.deepEqual(hex(rf(fps)), fps)
            let vs = [...fps]
            let ds = rf(vs)
            vs[0] = 'x'
            assert.strict.deepEqual(hex(ds), fps)
            let n = 0
            let once = [fps[0]]
            Object.defineProperty(once, 0, {
                get: () => (n++ === 0 ? fps[0] : fps[1])
            })
            assert.strict.deepEqual([hex(rf(once)), n], [[fps[0]], 1])
        })

    })

    describe('readConnOpt: 回傳值', function() {

        it('有效輸入: hostname、username、password原值, fdDownloadTemp轉絕對路徑(未給為./_wftpDownloadTemp), port與timeLimit依判準', function() {
            let r = readConnOpt({ ...base, port: 2121, timeLimit: 5000, fdDownloadTemp: './a/b' }, 21)
            assert.strict.deepEqual(r, { hostname: '127.0.0.1', port: 2121, username: 'u1', password: 'p1', timeLimit: 5000, fdDownloadTemp: path.resolve('./a/b') })
            let d = readConnOpt(base, 22)
            assert.strict.deepEqual(d, { hostname: '127.0.0.1', port: 22, username: 'u1', password: 'p1', timeLimit: 60000, fdDownloadTemp: path.resolve('./_wftpDownloadTemp') })
        })

        it('port: 與改前判準相同(正整數含數字字串取其整數, 其餘取預設); 讀取拋錯與opt非一般物件之port視為未給, 不拋錯', function() {
            //改前判準: ispint(v) ? cint(v) : 預設
            let vals = [21, 2121, '2121', ' 2121', '2121 ', 1, 65535, 70000, '1e3', 1e3, 0, -1, 1.5, '1.5', 'abc', '', ' ', '0x10', null, undefined, true, false, [], [80], {}, NaN, Infinity, new Number(80), () => {}, Symbol('s'), 10n] // eslint-disable-line no-new-wrappers
            for (let v of vals) {
                let exp = w.ispint(v) ? w.cint(v) : 7
                assert.strict.ok(readConnOpt({ ...base, port: v }, 7).port === exp, `port=${typeof v}:${typeof v === 'symbol' || typeof v === 'bigint' ? '' : String(v)}`)
            }
            assert.strict.ok(readConnOpt(getterThrow('port'), 7).port === 7, 'port讀取拋錯視為未給')
        })

        it('timeLimit: 與改前判準相同(數字或數字字串轉整數後須大於0, 其餘取預設60000); 讀取拋錯視為未給, 不拋錯', function() {
            //改前判準: isnum(v) ? cint(v) : 60000, 其後 > 0 才採用
            let vals = [5000, '5000', 1, 0.4, 0.6, 0, -1, -5000, '0', '-1', 1.5, '1e3', 2147483647, 2147483648, 1e15, NaN, Infinity, -Infinity, 'abc', '', null, undefined, true, false, [], [5000], {}, new Number(5000), () => {}, Symbol('s'), 10n] // eslint-disable-line no-new-wrappers
            for (let v of vals) {
                let n = w.isnum(v) ? w.cint(v) : 60000
                let exp = n > 0 ? n : 60000
                assert.strict.deepEqual(readConnOpt({ ...base, timeLimit: v }, 21).timeLimit, exp, `timeLimit=${typeof v}:${typeof v === 'symbol' || typeof v === 'bigint' ? '' : String(v)}`)
            }
            assert.strict.ok(readConnOpt(getterThrow('timeLimit'), 21).timeLimit === 60000, 'timeLimit讀取拋錯視為未給')
        })

        it('port、timeLimit於opt非一般物件時: hostname等嚴格鍵已先拒收(不讀port、timeLimit); 不帶嚴格鍵之讀取視為未給(readConnOpt之必須鍵缺則拋invalid opt)', function() {
            for (let [label, o] of nonPlain()) {
                assert.strict.ok(thrownOf(() => readConnOpt(o, 21)) === msgOpt, `opt為${label}`)
            }
        })

        it('檢查之值即使用之值: 每鍵只取一次, 第二次讀取才無效或不同之存取器不影響結果', function() {
            let calls = {}
            let once = (k, vals) => {
                let n = 0
                Object.defineProperty(o, k, {
                    enumerable: true,
                    get: () => {
                        calls[k] = (calls[k] || 0) + 1
                        return vals[Math.min(n++, vals.length - 1)]
                    }
                })
            }
            let o = {}
            once('hostname', ['h1', ''])
            once('username', ['u1', ''])
            once('password', ['p1', ''])
            once('port', [2121, 'abc'])
            once('timeLimit', [5000, 'abc'])
            once('fdDownloadTemp', ['./once', '', '\0'])
            let r = readConnOpt(o, 21)
            assert.strict.deepEqual(r, { hostname: 'h1', port: 2121, username: 'u1', password: 'p1', timeLimit: 5000, fdDownloadTemp: path.resolve('./once') })
            assert.strict.deepEqual(calls, { hostname: 1, username: 1, password: 1, port: 1, timeLimit: 1, fdDownloadTemp: 1 })
        })

    })

    describe('src盤點(規則R-OPT-02)', function() {

        it('建構設定之讀取只經readConnOpt(wsemi getOptReader): WFtp、CoreFTP、CoreSFTP不以lodash get直取建構opt, 各呼叫1處', function() {
            let src = (f) => fs.readFileSync(`./src/${f}`, 'utf8')
            //scanDirect, 以AST掃描對識別字opt之直取: 成員存取(opt.x、opt['x'])、lodash get(opt, ...)、展開(...opt)、解構(let { a } = opt)
            let scanDirect = (code) => {
                let ast = parse(code, { ecmaVersion: 'latest', sourceType: 'module' })
                let hits = []
                let isOpt = (n) => n !== null && n !== undefined && n.type === 'Identifier' && n.name === 'opt'
                let walk = (n) => {
                    if (n === null || typeof n !== 'object') {
                        return
                    }
                    if (Array.isArray(n)) {
                        n.forEach(walk)
                        return
                    }
                    if (typeof n.type !== 'string') {
                        return
                    }
                    if (n.type === 'MemberExpression' && isOpt(n.object)) {
                        hits.push('member')
                    }
                    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'get' && isOpt(n.arguments[0])) {
                        hits.push('get')
                    }
                    if (n.type === 'SpreadElement' && isOpt(n.argument)) {
                        hits.push('spread')
                    }
                    if (n.type === 'VariableDeclarator' && n.id.type === 'ObjectPattern' && isOpt(n.init)) {
                        hits.push('destructure')
                    }
                    for (let k of Object.keys(n)) {
                        walk(n[k])
                    }
                }
                walk(ast)
                return hits
            }
            //盲點自測: 掃描器須抓得到各種直取寫法, 且不誤抓一般傳遞與字串
            let pos = [
                ['get(opt, \'hostname\')', 'get'], ['let x = opt.hostname', 'member'], ['let y = opt[\'port\']', 'member'], ['z({ ...opt })', 'spread'], ['let { a, b } = opt', 'destructure'],
                ['if (opt?.x) {}', 'member'],
            ]
            for (let [s, kind] of pos) {
                assert.strict.ok(scanDirect(s).includes(kind), `掃描器須抓到${kind}: ${s}`)
            }
            for (let s of ['f(opt)', 'let m = `invalid opt.hostname: must`', 'g(optCall.x)', 'function h(opt = {}) { return k(opt, 1) }']) {
                assert.strict.deepEqual(scanDirect(s), [], `掃描器不得誤抓: ${s}`)
            }
            let nFiles = 0
            for (let f of ['WFtp.mjs', 'CoreFTP.mjs', 'CoreSFTP.mjs']) {
                nFiles++
                assert.strict.ok(!/lodash-es\/get/.test(src(f)) || f !== 'WFtp.mjs', 'WFtp.mjs不得再匯入lodash get')
                assert.strict.deepEqual(scanDirect(src(f)), [], `${f}不得直取建構opt(opt.<鍵>、opt[<鍵>]、get(opt, ...)、展開opt、解構opt)`)
            }
            assert.strict.ok(nFiles === 3, '掃描檔數')
            assert.strict.ok((src('WFtp.mjs').match(/readConnOpt\.readTransportation\(opt\)/g) || []).length === 1)
            assert.strict.ok((src('CoreFTP.mjs').match(/readConnOpt\(opt, 21\)/g) || []).length === 1)
            assert.strict.ok((src('CoreSFTP.mjs').match(/readConnOpt\(opt, 22\)/g) || []).length === 1)
            assert.strict.ok((src('CoreFTP.mjs').match(/readConnOpt\.readHostFingerprint\(opt, 'FTP'\)/g) || []).length === 1)
            assert.strict.ok((src('CoreSFTP.mjs').match(/readConnOpt\.readHostFingerprint\(opt, 'SFTP'\)/g) || []).length === 1)
            let s = src('readConnOpt.mjs')
            assert.strict.ok(/import getOptReader from 'wsemi\/src\/getOptReader\.mjs'/.test(s))
            assert.strict.ok((s.match(/getOptReader\(tag, opt\)/g) || []).length === 3, 'readTransportation、readConnOpt與readHostFingerprint各取一個讀取器')
            assert.strict.ok(!/from 'lodash/.test(s), 'readConnOpt不得匯入lodash')
            assert.strict.deepEqual(scanDirect(s), [], 'readConnOpt不得直取opt(只經讀取器)')
        })

    })

})
