//供api-download-cb-throw測試之子行程: 進度回調(cbProcess)每次皆拋錯, 執行下載(download或syncToLocal)後quit, 自然結束(不呼叫process.exit);
//  進度回調拋錯若未被攔下, 會成為未捕捉之例外使行程中止(子行程離開碼不為0, 不會印出done)
import WFtp from '../../src/WFtp.mjs'

let [transportation, port, mode, fdTemp, fpRemote, fpLocal] = process.argv.slice(2)

let ftp = WFtp({
    transportation,
    hostname: '127.0.0.1',
    port: Number(port),
    username: 'u1',
    password: 'p1',
    timeLimit: 20000,
    fdDownloadTemp: fdTemp,
})

let main = async () => {
    await ftp.conn()
    let n = 0
    let cb = () => {
        n++
        throw new Error('cb-boom')
    }
    let r = null
    if (mode === 'sync') {
        r = await ftp.syncToLocal(fpRemote, fpLocal, cb)
        console.log('sync num:', r.num)
    }
    else {
        r = await ftp.download(fpRemote, fpLocal, cb)
        console.log('download:', r)
    }
    console.log('cb calls more than once:', n > 1)
    await ftp.quit()
    console.log('flow done')
}

main()
    .catch((err) => {
        console.log('flow err:', String(err))
    })
