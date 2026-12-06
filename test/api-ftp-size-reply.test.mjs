import fs from 'fs'
import assert from 'assert'
import w from 'wsemi'
import { prepareDirs, put, harness, rejected, resolved } from './lib/connTestKit.mjs'


//FTP之SIZE回覆須為非負整數才算取得大小(規則R-DL-02、R-UL-03之SIZE判定之一致化, 排程第951項FT3)
//規格: SIZE之回覆(去除回覆碼後)不是非負整數者視為取不到大小: stat回size為0且rsize.err為固定字串(與SIZE指令被拒者同形),
//  download因無從核對大小而reject(`ftpDownload: can not get the size of file fpRemote`)且不傳輸(不送PASV、RETR).
//  改前缺陷: `213 abc`經cint得0而被當成大小為0之檔案, download照樣取檔並於傳輸後以大小不符失敗(已向伺服器取檔)
describe('api-ftp-size-reply', function() {

    let fdBase = './test/_tmp/ftp-size-reply'
    let h = null

    before(function() {
        w.fsDeleteFolder(fdBase)
    })

    beforeEach(function() {
        h = harness()
    })

    afterEach(async function() {
        await h.cleanup()
    })

    after(function() {
        w.fsDeleteFolder(fdBase)
    })

    //start, text為SIZE之回覆行(未給則照原版回213與實際大小)
    let start = async (name, text = null) => {
        let c = prepareDirs(fdBase, name)
        put(c.fdSrv, 'a.txt', 'REMOTE-A') //8位元組
        let hooks = text === null ? {} : { SIZE: ({ reply }) => reply(text) }
        let srv = await h.ftpServer({ fdRoot: c.fdSrv, hooks })
        let ftp = h.client('FTP', srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        return { c, srv, ftp }
    }

    //非負整數以外之回覆(去除回覆碼後): 非數字、數字夾雜文字、負數、小數、十六進位、指數溢位、空白
    //  不含「只有回覆碼」與「回覆碼和數字相連」(213、2131384928)之形狀: jsftp之回覆解析器不認無分隔字元之行, 回覆不完成而逾時(ftpRaw[size] timeout), 到不了本檔所驗之判定
    let bads = ['213 abc', '213 12abc', '213 -5', '213 -1', '213 1.5', '213 0x10', '213 1e999', '213 ', '213 NaN', '213 Infinity']

    for (let text of bads) {

        it(`SIZE回覆[${text}]: stat回size 0且rsize.err為固定字串; download於傳輸前以固定訊息reject, 不送PASV與RETR, 不建立目標檔`, async function() {
            let { c, srv, ftp } = await start(`bad-${bads.indexOf(text)}`, text)

            //stat: 規格(取不到大小者與SIZE被拒同形): size為0, rsize.err為字串
            let st = await resolved(ftp.stat('a.txt'), 'stat')
            assert.strict.deepEqual(st.size, 0)
            //  rsize.err為固定詞彙, 不含回覆內容(退化成原樣帶出伺服器回覆或其他文案者須判紅)
            assert.strict.deepEqual(st.rsize.err, 'invalid result from ftpSize: must be a non-negative integer', `rsize: ${JSON.stringify(st.rsize)}`)
            assert.strict.deepEqual(st.isFile, true) //MLST之結果不受影響

            //download: 規格(無從核對大小即拒絕, 不傳輸)
            let n0 = srv.cmds.length
            let fpLocal = `${c.fd}/out/a.txt`
            let e = await rejected(ftp.download('a.txt', fpLocal), 'download')
            assert.strict.deepEqual(e, 'ftpDownload: can not get the size of file fpRemote')
            let sent = srv.cmds.slice(n0).map((l) => l.split(' ')[0].toUpperCase())
            assert.strict.deepEqual(sent.filter((v) => v === 'PASV' || v === 'RETR'), [], `不得傳輸: ${sent}`)
            assert.strict.deepEqual(fs.existsSync(fpLocal), false)
        })

    }

    it('SIZE回覆為合法之非負整數(含0與前置空白之數字字串): 照舊取得大小(護欄案, 改前改後皆通過)', async function() {
        let { c, ftp } = await start('ok')
        let st = await resolved(ftp.stat('a.txt'), 'stat')
        assert.strict.deepEqual(st.size, 8)
        assert.strict.deepEqual(st.rsize.err, undefined)
        let fpLocal = `${c.fd}/out/a.txt`
        assert.strict.deepEqual(await resolved(ftp.download('a.txt', fpLocal), 'download'), 'ok')
        assert.strict.deepEqual(fs.readFileSync(fpLocal, 'utf8'), 'REMOTE-A')
    })

    it('SIZE回覆為-0(有效整數, 同改前cint之結果): size為0而非-0, 無rsize.err(護欄案)', async function() {
        let { ftp } = await start('minus-zero', '213 -0')
        let st = await resolved(ftp.stat('a.txt'), 'stat')
        assert.strict.deepEqual(st.size, 0) //deepStrictEqual以Object.is比較, -0不等於0
        assert.strict.deepEqual(st.rsize.err, undefined)
    })

    it('SIZE回覆為0(合法之空檔): stat回size 0且無rsize.err, download空檔成功(護欄案)', async function() {
        let c = prepareDirs(fdBase, 'zero')
        put(c.fdSrv, 'e.txt', '')
        let srv = await h.ftpServer({ fdRoot: c.fdSrv })
        let ftp = h.client('FTP', srv.port, { timeLimit: 5000, fdDownloadTemp: c.fdTemp })
        await resolved(ftp.conn(), 'conn')
        let st = await resolved(ftp.stat('e.txt'), 'stat')
        assert.strict.deepEqual(st.size, 0)
        assert.strict.deepEqual(st.rsize.err, undefined)
        let fpLocal = `${c.fd}/out/e.txt`
        assert.strict.deepEqual(await resolved(ftp.download('e.txt', fpLocal), 'download'), 'ok')
        assert.strict.deepEqual(fs.readFileSync(fpLocal, 'utf8'), '')
    })

})
