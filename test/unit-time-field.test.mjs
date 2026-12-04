import assert from 'assert'
import path from 'path'
import { spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { ms2time, listMs2time, modify2time } from '../src/timeField.mjs'


//時間欄位之字串化: 有效者為該時刻之本機時間字串, 無法解析者為''(使用者2026-12-03第846項, 主控裁示採甲);
//  MLST之modify依RFC 3659之time-val(14位數字, 可接小數秒; 秒值60只於23:59之閏秒有效, 視為次一秒), 其值為UTC時刻.
//  以回傳字串所指之時刻斷言(現代時刻各時區之偏移皆為15分之倍數, 結果與主機時區無關);
//  偏移非15分倍數之歷史時刻以子行程指定時區(第866項: 本機時間字串經wsemi之date2str, 偏移取最接近整分, 字串所指時刻即輸入時刻)
describe('unit-time-field', function() {

    //zoneCases, 各時區之歷史偏移案: probe為該毫秒數之getTimezoneOffset(分, 西為正); 偏移依Intl longOffset: Taipei +08:06、New York -04:56:02、Kathmandu +05:41:16、Amsterdam +00:17:30、Monrovia -00:44:30、Apia -11:26:56與+12:33:04
    //  listing為parse-listing所解析之列表時刻字串、該欄位視為格林威治時間之時刻與期望輸出(字串所指時刻須恰為該時刻, 含秒偏移亦然)
    let zoneCases = {
        'Asia/Taipei': { probe: -486, ms: [Date.UTC(1890, 0, 1), '1890-01-01T08:06:00+08:06'], listing: ['Jan 01  1890', Date.UTC(1890, 0, 1), '1890-01-01T08:06:00+08:06'] },
        'America/New_York': { probe: 296, ms: [Date.UTC(1850, 0, 1), '1849-12-31T19:04:00-04:56'], listing: ['Jan 01  1850', Date.UTC(1850, 0, 1), '1849-12-31T19:04:00-04:56'] },
        'Asia/Kathmandu': { probe: -341, ms: [Date.UTC(1900, 0, 1), '1900-01-01T05:41:00+05:41'], listing: ['Jan 01  1900', Date.UTC(1900, 0, 1), '1900-01-01T05:41:00+05:41'] },
        'Europe/Amsterdam': { probe: -17, ms: [Date.UTC(1850, 0, 1), '1850-01-01T00:18:00+00:18'], listing: ['Jan 01  1850', Date.UTC(1850, 0, 1), '1850-01-01T00:18:00+00:18'] },
        'Africa/Monrovia': { probe: 44, ms: [Date.UTC(1970, 0, 2), '1970-01-01T23:15:00-00:45'], listing: ['Jan 01  1970', Date.UTC(1970, 0, 1), '1969-12-31T23:15:00-00:45'] },
        'Pacific/Apia': { probe: 686, ms: [Date.UTC(1900, 0, 1), '1899-12-31T12:33:00-11:27'], listing: ['Jan 01  1890', Date.UTC(1890, 0, 1), '1890-01-01T12:33:00+12:33'] },
    }

    //runZone, 於指定時區之子行程呼叫timeField
    let runZone = (zone, input) => {
        let fp = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'runTimeField.mjs')
        let r = spawnSync(process.execPath, [fp, JSON.stringify(input)], { env: { ...process.env, TZ: zone }, encoding: 'utf8', windowsHide: true, timeout: 30000 })
        assert.strict.deepEqual(r.status, 0, `時區${zone}之子行程失敗: ${r.stderr}`)
        return JSON.parse(r.stdout)
    }

    for (let [zone, c] of Object.entries(zoneCases)) {

        it(`ms2time、listMs2time(${zone}): 偏移非15分倍數之時刻, 字串偏移取最接近整分, 字串所指時刻即該時刻(listMs2time為列表欄位視為格林威治時間之時刻)`, function() {
            let [ms, expectMs] = c.ms
            let [listing, listUtc, expectList] = c.listing
            let out = runZone(zone, { ms: [ms], listing: [listing] })
            assert.strict.deepEqual(out.offsets, [c.probe], '時區未生效')
            assert.strict.deepEqual(out.ms, [expectMs])
            assert.strict.deepEqual(Date.parse(out.ms[0]), ms)
            assert.strict.deepEqual(out.listing, [expectList])
            assert.strict.deepEqual(Date.parse(out.listing[0]), listUtc)
        })

    }

    it('listMs2time(Asia/Kathmandu): 列表時刻之偏移含秒(+05:41:16)而換算後時刻之偏移為+05:30者, 仍取列表欄位(不因整分偏移差秒)', function() {
        let out = runZone('Asia/Kathmandu', { listing: ['Dec 31  1919 23:00'] })
        assert.strict.deepEqual(out.listing, ['1920-01-01T04:30:00+05:30'])
    })

    it('ms2time: 負毫秒、年份0000與本機年份9999之邊界(UTC與New York)', function() {
        let u = runZone('UTC', { ms: [-1, Date.parse('0000-01-01T00:00:00Z')] })
        assert.strict.deepEqual(u.ms, ['1969-12-31T23:59:59+00:00', '0000-01-01T00:00:00+00:00'])
        let n = runZone('America/New_York', { ms: [Date.parse('+010000-01-01T00:00:00Z')] })
        assert.strict.deepEqual(n.ms, ['9999-12-31T19:00:00-05:00'])
    })

    it('listMs2time: 列表欄位之本機年份超出0000~9999回空字串(即使換算後之時刻落在範圍內); 年份0000~0099不對映為1900~1999', function() {
        //New York本機10000-01-01 00:00之毫秒數(UTC 05:00); Taipei本機-1年12月31日20:00之毫秒數(偏移+08:06)
        let n = runZone('America/New_York', { listMs: [Date.UTC(10000, 0, 1, 5), Date.parse('0050-03-04T09:56:02Z')] })
        assert.strict.deepEqual(n.listMs[0], '')
        //該毫秒數之本機欄位為0050-03-04 05:00:00(偏移-04:56:02), 視為格林威治時間後再以本機時間表示
        assert.strict.deepEqual(n.listMs[1], '0050-03-04T00:04:00-04:56')
        let t = runZone('Asia/Taipei', { listMs: [Date.parse('-000001-12-31T11:54:00Z')] })
        assert.strict.deepEqual(t.listMs, [''])
    })

    //instant, 回傳字串所指時刻; ''原樣
    let instant = (s) => (s === '' ? '' : Date.parse(s))

    it('modify2time: 有效time-val為該UTC時刻(閏年2月29日、小數秒、23:59:60之閏秒視為次日0時)', function() {
        let cases = [
            ['20240229235959', Date.UTC(2024, 1, 29, 23, 59, 59)],
            ['20240102030405.123456789', Date.UTC(2024, 0, 2, 3, 4, 5)],
            ['20240102030405.0', Date.UTC(2024, 0, 2, 3, 4, 5)],
            ['20161231235960', Date.UTC(2017, 0, 1, 0, 0, 0)],
            ['20150630235960.5', Date.UTC(2015, 6, 1, 0, 0, 0)],
        ]
        for (let [v, t] of cases) {
            assert.strict.deepEqual(instant(modify2time(v)), t, v)
        }
    })

    it('modify2time: 非time-val之值、欄位超出範圍、非字串一律回空字串', function() {
        let bad = [
            '', ' ', 'abc', '20240102', '202401020304', '2024010203040', '202401020304050', '20240102030405.', '20240102030405.a',
            ' 20240102030405', '20240102030405 ', '20240102030405Z', '2024-01-02T03:04:05Z', '2024-01-02 03:04:05', '1700000000000',
            '20230229000000', '20240230000000', '20241301000000', '20240100000000', '20240001000000', '20240102240000', '20240102036000',
            '20240102030461', '20240102123460', '20240102235860', '20240102225960',
            undefined, null, 0, 20240102030405, NaN, true, {}, [], ['20240102030405'],
        ]
        for (let v of bad) {
            assert.ok(modify2time(v) === '', `須為空字串: ${String(v)}`)
        }
    })

    it('ms2time: 毫秒數為該時刻; 非有限數字回空字串(undefined不得視為現在)', function() {
        let t = Date.UTC(2024, 10, 3, 5, 30, 0)
        assert.strict.deepEqual(instant(ms2time(t)), t)
        assert.strict.deepEqual(instant(ms2time(0)), 0)
        for (let v of [undefined, null, NaN, Infinity, -Infinity, '', '1700000000000', {}, new Date(0), 8.64e15 + 1]) {
            assert.ok(ms2time(v) === '', `須為空字串: ${String(v)}`)
        }
    })

    it('ms2time: 本機年份超出0000~9999者回空字串', function() {
        for (let v of [Date.UTC(10001, 0, 1), Date.UTC(-2, 5, 1), 8.64e15]) {
            assert.ok(ms2time(v) === '', `須為空字串: ${v}`)
        }
    })

    it('listMs2time: 列表解析之毫秒數取其本機時刻欄位視為格林威治時間; 非有限數字、本機年份超出0000~9999回空字串', function() {
        //以本機時間建立之毫秒數(同parse-listing之作法): 欄位2020-03-15 12:34:56視為UTC
        let ms = new Date(2020, 2, 15, 12, 34, 56).getTime()
        assert.strict.deepEqual(instant(listMs2time(ms)), Date.UTC(2020, 2, 15, 12, 34, 56))
        for (let v of [undefined, null, NaN, Infinity, '', '1700000000000', new Date(0), Date.UTC(10001, 0, 1), 8.64e15 + 1]) {
            assert.ok(listMs2time(v) === '', `須為空字串: ${String(v)}`)
        }
    })

})
