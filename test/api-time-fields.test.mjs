import assert from 'assert'
import fs from 'fs'
import path from 'path'
import { spawn } from 'child_process'
import { fileURLToPath } from 'url'
import w from 'wsemi'
import { prepareDirs, put, harness } from './lib/connTestKit.mjs'


//時間欄位(FTP之stat、ls之mtime; SFTP之stat、ls之atime、mtime)於不同主機時區之結果(真實WFtp經假伺服器, 各時區以子行程之env.TZ指定並確認生效)
//規格: 欄位為該時刻之主機本機時間字串'YYYY-MM-DDTHH:mm:ssZ'(JSDoc範例: mtime: '2023-08-18T16:32:00+08:00'), 無法解析者為''(使用者2026-12-03第846項, 主控裁示採甲);
//  FTP之stat取MLST之modify, 其值依RFC 3659為UTC時刻(time-val), 所指時刻不得隨主機時區而異(含落在主機夏令空窗、整日跳過之時刻與年份0000~0099);
//  非time-val之值、欄位超出範圍(秒值60只於23:59之閏秒有效)、轉本機後年份超出4位者為'';
//  FTP之ls取伺服器列表字串之時刻視為格林威治時間; SFTP之atime、mtime為伺服器回報之時刻, 伺服器未回報時間屬性者為'';
//  偏移非15分倍數之歷史時刻(地方平時), 偏移取最接近整分且字串所指時刻即該時刻(第866項: 經wsemi之date2str; 改前dayjs取整至15分)
describe('api-time-fields', function() {

    let fdBase = './test/_tmp/api-time-fields'
    let h = harness()
    let TL = 8000

    //mlstValues, MLST之modify事實值(null代表回應不含modify事實)
    let mlstValues = {
        'utc.txt': '20240101000000.000',
        'frac.txt': '20240310023000.123456',
        'leap.txt': '20231231235960',
        'gapNy.txt': '20240310023000',
        'gapLondon.txt': '20240331013000',
        'skippedApia.txt': '20111230120000',
        'gapLordHowe.txt': '20241006021500',
        'year50.txt': '00500304050607',
        'y9999.txt': '99991231235959',
        'nomodify.txt': null,
        'nosec.txt': '202401010000',
        'text.txt': 'abc',
        'dashed.txt': '2024-01-01T00:00:00Z',
        'feb30.txt': '20240230000000',
        'hour25.txt': '20240101250000',
        'hour24.txt': '20240101240000',
        'leapMid.txt': '20240101123460',
        'lmt1850.txt': '18500101000000',
    }

    //unparseable, 無法解析之modify(各時區皆須為'')
    let unparseable = ['nomodify.txt', 'nosec.txt', 'text.txt', 'dashed.txt', 'feb30.txt', 'hour25.txt', 'hour24.txt', 'leapMid.txt']

    //zones, 時區與其2024-01-15、2024-07-15之getTimezoneOffset(分, 西為正)
    let zones = {
        'UTC': [0, 0],
        'Asia/Taipei': [-480, -480],
        'America/New_York': [300, 240],
        'Europe/London': [0, -60],
        'Pacific/Apia': [-780, -780],
        'Australia/Lord_Howe': [-660, -630],
    }

    //expectStat, FTP之stat: 同一時刻之各時區本機時間字串(手寫; gapNy之時刻落在紐約夏令空窗, gapLondon落在倫敦, skippedApia為Apia整日跳過之2011-12-30, gapLordHowe落在Lord_Howe之半小時空窗;
    //  frac為帶小數秒之空窗時刻; leap為閏秒(視為次一秒); y9999於正偏移時區轉本機後為年份10000而為'';
    //  lmt1850為地方平時(偏移依Intl longOffset: Taipei +08:06、New York -04:56:02、London 0、Apia +12:33:04、Lord_Howe +10:36:20), 偏移取最接近整分)
    let expectStat = {
        'UTC': {
            'utc.txt': '2024-01-01T00:00:00+00:00',
            'frac.txt': '2024-03-10T02:30:00+00:00',
            'leap.txt': '2024-01-01T00:00:00+00:00',
            'gapNy.txt': '2024-03-10T02:30:00+00:00',
            'gapLondon.txt': '2024-03-31T01:30:00+00:00',
            'skippedApia.txt': '2011-12-30T12:00:00+00:00',
            'gapLordHowe.txt': '2024-10-06T02:15:00+00:00',
            'y9999.txt': '9999-12-31T23:59:59+00:00',
            'lmt1850.txt': '1850-01-01T00:00:00+00:00',
        },
        'Asia/Taipei': {
            'utc.txt': '2024-01-01T08:00:00+08:00',
            'frac.txt': '2024-03-10T10:30:00+08:00',
            'leap.txt': '2024-01-01T08:00:00+08:00',
            'gapNy.txt': '2024-03-10T10:30:00+08:00',
            'gapLondon.txt': '2024-03-31T09:30:00+08:00',
            'skippedApia.txt': '2011-12-30T20:00:00+08:00',
            'gapLordHowe.txt': '2024-10-06T10:15:00+08:00',
            'y9999.txt': '',
            'lmt1850.txt': '1850-01-01T08:06:00+08:06',
        },
        'America/New_York': {
            'utc.txt': '2023-12-31T19:00:00-05:00',
            'frac.txt': '2024-03-09T21:30:00-05:00',
            'leap.txt': '2023-12-31T19:00:00-05:00',
            'gapNy.txt': '2024-03-09T21:30:00-05:00',
            'gapLondon.txt': '2024-03-30T21:30:00-04:00',
            'skippedApia.txt': '2011-12-30T07:00:00-05:00',
            'gapLordHowe.txt': '2024-10-05T22:15:00-04:00',
            'y9999.txt': '9999-12-31T18:59:59-05:00',
            'lmt1850.txt': '1849-12-31T19:04:00-04:56',
        },
        'Europe/London': {
            'utc.txt': '2024-01-01T00:00:00+00:00',
            'frac.txt': '2024-03-10T02:30:00+00:00',
            'leap.txt': '2024-01-01T00:00:00+00:00',
            'gapNy.txt': '2024-03-10T02:30:00+00:00',
            'gapLondon.txt': '2024-03-31T02:30:00+01:00',
            'skippedApia.txt': '2011-12-30T12:00:00+00:00',
            'gapLordHowe.txt': '2024-10-06T03:15:00+01:00',
            'y9999.txt': '9999-12-31T23:59:59+00:00',
            'lmt1850.txt': '1850-01-01T00:00:00+00:00',
        },
        'Pacific/Apia': {
            'utc.txt': '2024-01-01T13:00:00+13:00',
            'frac.txt': '2024-03-10T15:30:00+13:00',
            'leap.txt': '2024-01-01T13:00:00+13:00',
            'gapNy.txt': '2024-03-10T15:30:00+13:00',
            'gapLondon.txt': '2024-03-31T14:30:00+13:00',
            'skippedApia.txt': '2011-12-31T02:00:00+14:00',
            'gapLordHowe.txt': '2024-10-06T15:15:00+13:00',
            'y9999.txt': '',
            'lmt1850.txt': '1850-01-01T12:33:00+12:33',
        },
        'Australia/Lord_Howe': {
            'utc.txt': '2024-01-01T11:00:00+11:00',
            'frac.txt': '2024-03-10T13:30:00+11:00',
            'leap.txt': '2024-01-01T11:00:00+11:00',
            'gapNy.txt': '2024-03-10T13:30:00+11:00',
            'gapLondon.txt': '2024-03-31T12:30:00+11:00',
            'skippedApia.txt': '2011-12-30T23:00:00+11:00',
            'gapLordHowe.txt': '2024-10-06T13:15:00+11:00',
            'y9999.txt': '',
            'lmt1850.txt': '1850-01-01T10:36:00+10:36',
        },
    }

    //expectLs, FTP之ls: 列表行時刻'Jan 01  2020'(當日0時)視為格林威治時間
    let expectLs = {
        'UTC': '2020-01-01T00:00:00+00:00',
        'Asia/Taipei': '2020-01-01T08:00:00+08:00',
        'America/New_York': '2019-12-31T19:00:00-05:00',
        'Europe/London': '2020-01-01T00:00:00+00:00',
        'Pacific/Apia': '2020-01-01T14:00:00+14:00',
        'Australia/Lord_Howe': '2020-01-01T11:00:00+11:00',
    }

    //expectLsLmt, FTP之ls: 列表行時刻'Jan 01  1890'(地方平時)視為格林威治時間(Apia、Lord_Howe偏移含秒, 字串仍指恰該時刻)
    let expectLsLmt = {
        'UTC': '1890-01-01T00:00:00+00:00',
        'Asia/Taipei': '1890-01-01T08:06:00+08:06',
        'America/New_York': '1889-12-31T19:00:00-05:00',
        'Europe/London': '1890-01-01T00:00:00+00:00',
        'Pacific/Apia': '1890-01-01T12:33:00+12:33',
        'Australia/Lord_Howe': '1890-01-01T10:36:00+10:36',
    }

    //expectSftp, SFTP之atime=2024-11-03T05:30:00Z、mtime=2024-11-03T06:30:00Z(紐約兩次01:30以偏移區分)
    let expectSftp = {
        'UTC': { atime: '2024-11-03T05:30:00+00:00', mtime: '2024-11-03T06:30:00+00:00' },
        'Asia/Taipei': { atime: '2024-11-03T13:30:00+08:00', mtime: '2024-11-03T14:30:00+08:00' },
        'America/New_York': { atime: '2024-11-03T01:30:00-04:00', mtime: '2024-11-03T01:30:00-05:00' },
        'Europe/London': { atime: '2024-11-03T05:30:00+00:00', mtime: '2024-11-03T06:30:00+00:00' },
        'Pacific/Apia': { atime: '2024-11-03T18:30:00+13:00', mtime: '2024-11-03T19:30:00+13:00' },
        'Australia/Lord_Howe': { atime: '2024-11-03T16:30:00+11:00', mtime: '2024-11-03T17:30:00+11:00' },
    }

    let results = {}
    let resultMonrovia = {}

    //runClient, 起子行程(非同步, 假伺服器在本行程), 回傳解析後之結果
    let runClient = (zone, ftpPort, sftpPort) => {
        let fpClient = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'clientTimeFields.mjs')
        return new Promise((resolve, reject) => {
            let args = [fpClient, ftpPort, sftpPort, TL, JSON.stringify(Object.keys(mlstValues))].map(String)
            let child = spawn(process.execPath, args, { env: { ...process.env, TZ: zone }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 60000 })
            let out = ''
            let err = ''
            child.stdout.on('data', (d) => {
                out += d.toString()
            })
            child.stderr.on('data', (d) => {
                err += d.toString()
            })
            child.on('error', reject)
            child.on('close', (code) => {
                if (code !== 0) {
                    reject(new Error(`時區${zone}之子行程離開碼${code}: ${out}${err}`))
                    return
                }
                resolve(JSON.parse(out.trim().split('\n').pop()))
            })
        })
    }

    before(async function() {
        let c = prepareDirs(fdBase, 'srv')
        for (let name of Object.keys(mlstValues)) {
            put(c.fdSrv, name, 'x')
        }
        put(c.fdSrv, 'a.txt', 'a-body')
        put(c.fdSrv, 'noattr.txt', 'x')
        put(c.fdSrv, 'lmt1971.txt', 'x')
        let fpA = path.join(c.fdSrv, 'a.txt')
        fs.utimesSync(fpA, new Date('2024-11-03T05:30:00Z'), new Date('2024-11-03T06:30:00Z'))
        fs.utimesSync(path.join(c.fdSrv, 'lmt1971.txt'), new Date('1971-01-02T00:00:00Z'), new Date('1971-06-01T00:00:00Z'))
        let ftpSrv = await h.ftpServer({
            fdRoot: c.fdSrv,
            hooks: {
                CMD: ({ cmd, arg, reply }) => {
                    if (cmd === 'MLST') {
                        let v = mlstValues[arg]
                        let fact = v === null ? '' : `modify=${v};`
                        reply(`250-Listing ${arg}\r\n type=file;${fact} ${arg}\r\n250 End`)
                        return true
                    }
                    if (cmd === 'STAT') {
                        reply(`211-Status of ${arg}\r\n -rw-r--r-- 1 ftp ftp 5 Jan 01  2020 old.txt\r\n -rw-r--r-- 1 ftp ftp 5 Jan 01  1890 lmt.txt\r\n211 End`)
                        return true
                    }
                    return false
                },
            },
        })
        let sftpSrv = await h.sftpServer({
            fdRoot: c.fdSrv,
            hooks: {
                //noattr.txt不回報時間屬性(SFTP之ACMODTIME旗標未設)
                attrs: (attrs, p) => {
                    if (!p.endsWith('noattr.txt')) {
                        return attrs
                    }
                    let { atime, mtime, ...rest } = attrs
                    return rest
                },
            },
        })
        for (let zone of Object.keys(zones)) {
            results[zone] = await runClient(zone, ftpSrv.port, sftpSrv.port)
        }
        //Africa/Monrovia至1972-01-07之偏移為-00:44:30(非15分倍數), 供SFTP之atime、mtime案
        resultMonrovia = await runClient('Africa/Monrovia', ftpSrv.port, sftpSrv.port)
    })

    it('SFTP之stat與ls(Africa/Monrovia, 1971年): atime、mtime之偏移取最接近整分且字串所指時刻即伺服器回報之時刻', function() {
        assert.strict.deepEqual([resultMonrovia.zone, resultMonrovia.sftpStatLmt], ['Africa/Monrovia', { atime: '1971-01-01T23:15:00-00:45', mtime: '1971-05-31T23:15:00-00:45' }])
        assert.strict.deepEqual(resultMonrovia.sftpLs['lmt1971.txt'], resultMonrovia.sftpStatLmt)
    })

    after(async function() {
        await h.cleanup()
        w.fsDeleteFolder(fdBase)
    })

    it('前提: 各子行程之時區確已依env.TZ生效(時區名與1月、7月之偏移)', function() {
        for (let [zone, offsets] of Object.entries(zones)) {
            assert.strict.deepEqual([results[zone].zone, results[zone].offsets], [zone, offsets])
        }
    })

    for (let zone of Object.keys(zones)) {

        it(`FTP之stat(${zone}): MLST之modify為UTC時刻, mtime為該時刻之本機時間字串(含落在本機夏令空窗、整日跳過之時刻、小數秒與閏秒; 轉本機後年份超出4位者為'')`, function() {
            let got = {}
            for (let name of Object.keys(expectStat[zone])) {
                got[name] = results[zone].ftpStat[name]
            }
            assert.strict.deepEqual(got, expectStat[zone])
        })

        it(`FTP之ls(${zone}): 列表之時刻視為格林威治時間; SFTP之stat與ls(${zone}): atime、mtime為該時刻之本機時間字串`, function() {
            assert.strict.deepEqual(results[zone].ftpLs['old.txt'], expectLs[zone])
            assert.strict.deepEqual(results[zone].ftpLs['lmt.txt'], expectLsLmt[zone])
            assert.strict.deepEqual(results[zone].sftpStat, expectSftp[zone])
            assert.strict.deepEqual(results[zone].sftpLs['a.txt'], expectSftp[zone])
        })

    }

    it('FTP之stat: 年份0000~0099之modify不對映為1900~1999(UTC主機)', function() {
        assert.strict.deepEqual(results['UTC'].ftpStat['year50.txt'], '0050-03-04T05:06:07+00:00')
    })

    it('FTP之stat: 無modify事實、非time-val之值、欄位超出範圍者, mtime一律為空字串(各時區)', function() {
        for (let zone of Object.keys(zones)) {
            let got = {}
            for (let name of unparseable) {
                got[name] = results[zone].ftpStat[name]
            }
            assert.strict.deepEqual(got, Object.fromEntries(unparseable.map((name) => [name, ''])), zone)
        }
    })

    it('SFTP之stat與ls: 伺服器未回報時間屬性者, atime、mtime為空字串(各時區)', function() {
        for (let zone of Object.keys(zones)) {
            assert.strict.deepEqual(results[zone].sftpStatNoattr, { atime: '', mtime: '' }, zone)
            assert.strict.deepEqual(results[zone].sftpLs['noattr.txt'], { atime: '', mtime: '' }, zone)
        }
    })

})
