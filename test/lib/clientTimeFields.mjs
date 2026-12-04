//供api-time-fields測試之子行程: 於父行程以env.TZ指定之時區下, 取FTP之stat、ls與SFTP之stat、ls回傳之時間欄位, 以JSON一行輸出
//  用法: node clientTimeFields.mjs <ftpPort> <sftpPort> <timeLimit> <FTP之stat目標名稱JSON陣列>
import WFtp from '../../src/WFtp.mjs'

let [ftpPort, sftpPort, timeLimit, namesJson] = process.argv.slice(2)

let make = (transportation, port) => WFtp({
    transportation,
    hostname: '127.0.0.1',
    port: Number(port),
    username: 'u1',
    password: 'p1',
    timeLimit: Number(timeLimit),
})

let main = async () => {

    //zone、offsets, 供父行程確認env.TZ確已生效
    let out = {
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        offsets: [new Date(Date.UTC(2024, 0, 15)).getTimezoneOffset(), new Date(Date.UTC(2024, 6, 15)).getTimezoneOffset()],
        ftpStat: {},
        ftpLs: {},
        sftpStat: {},
        sftpStatNoattr: {},
        sftpStatLmt: {},
        sftpLs: {},
    }

    let ftp = make('FTP', ftpPort)
    await ftp.conn()
    for (let name of JSON.parse(namesJson)) {
        let r = await ftp.stat(name)
        out.ftpStat[name] = r.mtime
    }
    for (let f of await ftp.ls('.')) {
        out.ftpLs[f.name] = f.mtime
    }
    await ftp.quit()

    let sftp = make('SFTP', sftpPort)
    await sftp.conn()
    let st = await sftp.stat('./a.txt')
    out.sftpStat = { atime: st.atime, mtime: st.mtime }
    let stNo = await sftp.stat('./noattr.txt')
    out.sftpStatNoattr = { atime: stNo.atime, mtime: stNo.mtime }
    let stLmt = await sftp.stat('./lmt1971.txt')
    out.sftpStatLmt = { atime: stLmt.atime, mtime: stLmt.mtime }
    for (let f of await sftp.ls('.')) {
        out.sftpLs[f.name] = { atime: f.atime, mtime: f.mtime }
    }
    await sftp.quit()

    process.stdout.write(`${JSON.stringify(out)}\n`)
}

main().catch((err) => {
    process.stdout.write(`ERR ${String((err && err.stack) || err)}\n`)
    process.exitCode = 1
})
