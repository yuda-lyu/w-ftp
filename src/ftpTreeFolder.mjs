import get from 'lodash-es/get.js'
import each from 'lodash-es/each.js'
import ispint from 'wsemi/src/ispint.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import isfun from 'wsemi/src/isfun.mjs'
import getFileName from 'wsemi/src/getFileName.mjs'
import pmSeries from 'wsemi/src/pmSeries.mjs'


function ftpTreeFolder(fd, ftpLs, opt = {}) {
    let level = 1

    //check
    if (!isfun(ftpLs)) {
        return Promise.reject(`ftpLs is not a function`)
    }

    //check fd, 必填之遠端資料夾須為非空字串(規則R-ARG-07): 未給時ftpLs會改列目前資料夾, 而組出之路徑為'undefined/名稱'與其他路徑比對不上
    if (!isestr(fd)) {
        return Promise.reject(`ftpTreeFolder: invalid fd: must be a non-empty string`)
    }

    //checkName, 呼叫端給之檢查(name, fd)(不合即拋錯; fd為其所在之遠端資料夾), 必填: 伺服器回報之名稱須經檢查才組成路徑
    let checkName = get(opt, 'checkName')
    if (!isfun(checkName)) {
        return Promise.reject(`opt.checkName is not a function`)
    }

    //levelLimit
    let levelLimit = get(opt, 'levelLimit')
    if (!ispint(levelLimit)) {
        levelLimit = null
    }

    let pathMerge = (p1, p2) => {
        let p = `${p1}/${p2}` //path.resolve(p1, p2)
        return p
    }

    //rs, 各層共用, 依走訪次序逐項附加
    let rs = []

    //tree
    let tree = async (fd) => {

        //readdirSync
        let items = await ftpLs(fd)

        //checkName, 本次列舉之全部名稱於使用任一名稱(含遞迴列舉)前檢查
        each(items, (item) => {
            checkName(get(item, 'name'), fd)
        })

        //each
        await pmSeries(items, async(item) => {
            // console.log(item)

            //fp
            let fp = pathMerge(fd, item.name)
            // console.log('fd=', fd, 'item.name=', item.name)
            // console.log('fp', fp)
            // console.log('getFileName(fp)', getFileName(fp))

            //proc
            if (item.isFolder) {

                //push
                rs.push({
                    ...item,
                    isFolder: true,
                    level,
                    rpath: fp,
                    name: getFileName(fp),
                })

                //tree
                level += 1
                if (level <= levelLimit || levelLimit === null) {
                    await tree(fp)
                }

                level -= 1

            }
            else {

                //push
                rs.push({
                    ...item,
                    isFolder: false,
                    level,
                    rpath: fp,
                    name: getFileName(fp),
                })

            }

        })

        return rs
    }

    return tree(fd)
}


export default ftpTreeFolder
