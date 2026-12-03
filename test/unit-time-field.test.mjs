import assert from 'assert'
import { ms2time, listMs2time, modify2time } from '../src/timeField.mjs'


//時間欄位之字串化: 有效者為該時刻之本機時間字串, 無法解析者為''(使用者2026-12-03第846項, 主控裁示採甲);
//  MLST之modify依RFC 3659之time-val(14位數字, 可接小數秒; 秒值60只於23:59之閏秒有效, 視為次一秒), 其值為UTC時刻.
//  以回傳字串所指之時刻斷言(現代時刻各時區之偏移皆為15分之倍數, 結果與主機時區無關)
describe('unit-time-field', function() {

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
        for (let v of [undefined, null, NaN, Infinity, -Infinity, '', '1700000000000', {}, 8.64e15 + 1]) {
            assert.ok(ms2time(v) === '', `須為空字串: ${String(v)}`)
        }
    })

    it('ms2time: 本機年份超出0000~9999者回空字串', function() {
        for (let v of [Date.UTC(10001, 0, 1), Date.UTC(-2, 5, 1), 8.64e15]) {
            assert.ok(ms2time(v) === '', `須為空字串: ${v}`)
        }
    })

    it('listMs2time: 列表解析之毫秒數取其本機時刻欄位視為格林威治時間; 非有限數字回空字串', function() {
        //以本機時間建立之毫秒數(同parse-listing之作法): 欄位2020-03-15 12:34:56視為UTC
        let ms = new Date(2020, 2, 15, 12, 34, 56).getTime()
        assert.strict.deepEqual(instant(listMs2time(ms)), Date.UTC(2020, 2, 15, 12, 34, 56))
        for (let v of [undefined, null, NaN, Infinity, '', '1700000000000']) {
            assert.ok(listMs2time(v) === '', `須為空字串: ${String(v)}`)
        }
    })

})
