// ==UserScript==
// @name         GeoFS Type11 Radar Track - Live Radar
// @version      2.14
// @description  Type11 Radar Track の後部レーダー席の画面に、実際に飛んでいる他プレイヤーの位置を映す。検索して選んだ機体の情報を、近くにいる同じアドオン入りの SAM Car / SAM Track へ送る。発射機は受信した目標の方向へ自動で向き、このアドオンを入れている人だけを狙ってミサイルを1発ずつ撃てる。命中された人は、やり直すまで自分の機体のエンジンと操縦が止まる（設定 HIT_EFFECT で無効にできる）。狙われた人にはロックオン警報とミサイル接近警報が出る（Extra Vehicles Add-on Loader と一緒に使う）
// @match        https://geo-fs.com/geofs.php*
// @match        https://*.geo-fs.com/geofs.php*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geo-fs.com
// @grant        none
// ==/UserScript==

(function () {
    'use strict';

    /* ------------------------------------------------------------------ *
     *  ★ 設定
     * ------------------------------------------------------------------ */
    // 起動時の表示範囲(km)。下の RANGES のどれかにする
    const START_RANGE = 40;

    // true : 空中線を回していない間はレーダーがOFFになる（画面が消え、SAM への送信も止まる）
    // false: 空中線を格納していても常に映る
    const REQUIRE_ANTENNA = true;

    // 目標情報が届く距離(km)。レーダー車と SAM がこの距離より離れると送受信しない
    const LINK_KM = 20;

    // 目標情報を受け取る車両。id は Add-on Loader の一覧と同じ値にする
    //   name / url : ID以外での見分け方（表示名 / モデルのファイル名）
    //   state      : 車両の aircraft.json が発射機の角度を持っている場所（definition の中の名前）
    //   origin     : 発射機の旋回軸の位置（右, 前, 上）m
    //   az         : 左右に向ける限界(度)。180 = 全周
    //   elMax      : 上を向ける限界(度)。今の左右の角度(0〜180)によって変わる
    //   unlock     : (任意) 車両側の制御にある左右の制限。自動の間だけ外す。[元の文, 差し替える文]
    //   missile    : (任意) 撃てる車両だけ。単位は m。tubes = 発射管の左右の位置（この順に撃つ）, center = 仰角の軸から見た弾の中心[前, 上],
    //                turret / gun = 旋回軸 / 仰角の軸の位置[右, 前, 上], lid = 蓋の角度の値の名前, lidOpen = 開いたとみなす値
    //                lidControl = 蓋を動かす GeoFS の操作, tilt = (任意) 発射管が砲架に対して上を向いている角度(度)
    //   continuous : (任意) true なら左右の角度を180°で折り返さずに持つ
    //                （aircraft.json の multiplayerSync の wrap に左右の角度が無い車両用。ほかの人の画面で逆回りに見えるのを防ぐ）
    const SAM_LIST = [
        {
            id: "9121", name: /sam ?car/i, url: /samcar/i, state: "ssm", origin: [0, -1.5, 0.69], az: 180,
            unlock: ["a=c(a,-95,95);", "if(!Z)a=c(a,-95,95);"], continuous: true,
            missile: {
                tubes: [-0.8191, -0.2704, 0.279, 0.8277], center: [0.7059, 0.8093], tilt: 8.74,
                turret: [0, -1.5031, 0.474], gun: [0, -0.4623, 0.213], lid: "airbrakesPosition", lidOpen: 0.95, lidControl: "airbrakes"
            },
            elMax: (a) => Math.min(50, Math.max(37, 62 - 1.25 * a))
        },
        {
            id: "9125", name: /sam ?track/i, url: /type11launcher/i, state: "trk", origin: [0, -2.155, 1.21], az: 180,
            missile: {
                tubes: [-0.8191, -0.2704, 0.279, 0.8277], center: [0.82, 0.6929],
                turret: [0, -2.155, 1.0018], gun: [0, -0.4616, 0.213], lid: "l11Ld", lidOpen: 95, lidControl: "gear"
            },
            elMax: (a) => a < 115 ? 50 : a < 128 ? 50 - (a - 115) * 0.85 : a < 155 ? 39 : 39 + (a - 155) * 0.4
        }
    ];

    // true にすると、SAM Car / SAM Track が目標情報を受信した時に、発射機が自動で目標の方向を向く
    const AUTO_TURRET = true;

    // 距離に応じた仰角の補正。目標の方向より、遠いほど上を向ける
    //   minKm 以下で +0°、maxKm 以上で +maxDeg。その間は距離に比例する。maxDeg を 0 にすると補正しない
    const LOFT = { minKm: 0, maxKm: 20, maxDeg: 40 };

    // ミサイル。maxKm = 撃てる距離, maxSec = 飛べる時間, reloadSec = 全弾撃った後の再装填の時間
    const MISSILE = { maxKm: 40, maxSec: 90, reloadSec: 20 };

    // true : 自分の機体にミサイルが命中すると、エンジンと操縦が止まる（フライトをやり直すか、機体を乗り換えると直る）
    // false: 命中しても影響を受けない
    const HIT_EFFECT = true;
    const HIT_GRACE_SEC = 20;       // 直ってからこの時間は、命中しても影響を受けない

    // ミサイルを1発撃つキー（SAM Car / SAM Track）。"" で無効（画面のボタンでも撃てる）
    const FIRE_KEY = "l";

    // 対地ミサイルを積む機体(MQ-9)のキー。地上車両をロック → もう一度で発射、Shift + このキーでロック解除。"" で無効（画面のボタンでも操作できる）
    const STRIKE_KEY = "u";

    // 対地ミサイルを積む機体。id = GeoFS の機体ID, model = パイロンとミサイルのモデル（原点と向きは機体のモデルと同じ）
    //   mounts : この順に撃つ。node = モデルの中のミサイルのノード名（撃つと消える）, pos = その中心の位置[右, 前, 上](m)
    const STRIKE_LIST = [
        {
            id: "2989", label: "AGM-114",
            model: "https://raw.githubusercontent.com/OC135/test8/refs/heads/main/ammomq91.glb",
            mounts: [
                { node: "円柱.001", pos: [1.77, -0.1208, -0.4028] },
                { node: "円柱.007", pos: [-1.77, -0.1208, -0.4028] },
                { node: "円柱.002", pos: [1.45, -0.1208, -0.4028] },
                { node: "円柱.008", pos: [-1.45, -0.1208, -0.4028] },
                { node: "円柱.005", pos: [1.0813, -0.1208, -0.4028] },
                { node: "円柱.003", pos: [-1.0813, -0.1208, -0.4028] },
                { node: "円柱.004", pos: [0.7614, -0.1208, -0.4028] },
                { node: "円柱.006", pos: [-0.7614, -0.1208, -0.4028] }
            ]
        }
    ];
    // maxKm = ロックできる距離, maxSec = 飛べる時間, reloadSec = 全弾撃った後の再装填の時間, flare = フレアでそらせるか
    const AGM = { maxKm: 10, maxSec: 60, reloadSec: 20, flare: false };
    // 車輪があって翼が無い機体は、自動で地上車両とみなす。それで見分けられない車両のIDをここに足す（例: "1234"）
    const GROUND_IDS = [];

    // 自分が狙われた時の警報（ロックオン警報・ミサイル接近警報）。false で出さない
    const WARNING = true;
    const WARN_VOLUME = 0.5;        // 警報音の大きさ 0〜1。0 で音なし（GeoFSの消音にも従う）

    // フレア。key を押している間だけ出る。"" で無効
    //   maxKm     : ミサイルがこの距離より近い時だけ効く
    //   chance    : フレア1発ごとに、ミサイルがそれる確率（0.05 = 5%）。ミサイルから見たフレアの位置で変わる
    //               front = 自機の手前（後ろから撃たれた時）, side = 自機の左右, back = 自機の向こう側（前から撃たれた時）
    //   turnBonus : 機体を turnDeg 度以上傾けて旋回している間、確率をこの倍にする
    const FLARE = {
        key: "i", maxKm: 5, chance: { front: 0.1, side: 0.05, back: 0.015 }, turnBonus: 2, turnDeg: 45,
        everyMs: 200, lifeMs: 1500, size: 2.5, volume: 1,
        image: "https://oc135.github.io/test6/flare1.png.png", sound: "https://oc135.github.io/test/gunsound1.mp3"
    };

    // SAM に乗っている時に、発射機の自動／手動を切り替えるキー。"" で無効
    const TURRET_KEY = "u";

    // 表示範囲を順に切り替えるキー（レーダー席にいる時だけ有効）。"" で無効
    const RANGE_KEY = "u";

    /* ------------------------------------------------------------------ *
     *  車両モデル (type11radar4.glb) に合わせた定数
     *  モデル側の画面の形やテクスチャ配置を変えた時だけ直す
     * ------------------------------------------------------------------ */
    const SCREEN_NODE = "fcs";               // 画面を含むノード
    const SCREEN_MATERIAL = "screens";       // 画面のマテリアル名（旧エンジン用）
    const VEHICLE_NODES = ["fcs", "sweep", "radarArm"];   // これが全部あるモデルを Type11 とみなす
    const ATLAS = 2048;                      // 画面テクスチャの一辺(px)
    const W = 1000, H = 780;                 // そのうち「空域表示」が占める左上の範囲(px)
    const CX = 390, CY = 400, R = 339;       // PPIの中心と半径(px)。回転する光の筋と同じ位置
    // 画面の四隅（SCREEN_NODE のローカル座標）: 左上・右上・左下
    const QUAD = { tl: [-0.66, 2.552, 3.084], tr: [-0.26, 2.552, 3.084], bl: [-0.66, 2.243, 3.127] };

    const RANGES = [10, 20, 40, 80, 160, 320];
    const TRACK_KM = 330;                    // この距離より遠い機体は追尾しない
    const TRAIL_POINTS = 12;                 // 航跡の点の数
    const MAX_AGE_MS = 60000;                // 位置情報がこれより古い機体は消す
    const TICK_MS = 100, DRAW_MS = 250;

    /* ------------------------------------------------------------------ */

    const COL = {
        bg: "#020b0e", panel: "#0b1b20", line: "#1d4a4c", head: "#0d1c22",
        green: "#3ddc6e", dim: "#1f6b3c", cyan: "#4fb8dc", orange: "#f5a92e",
        text: "#d6e6e2", pick: "#ffe14d", foe: "#ff5a4a", faint: "#3b5f62", on: "#17423f"
    };
    const FONT = '"Noto Sans JP","Noto Sans CJK JP","Yu Gothic UI","Meiryo","Hiragino Sans",sans-serif';
    const log = (...a) => console.log("[Type11 Live Radar]", ...a);
    // GeoFSの画面下の通知欄に出す（動いているかどうかを目で確認できるように）
    const notify = (msg) => {
        log(msg);
        try { ui.notification.show("Type11 レーダー: " + msg); } catch (e) { /* 通知欄が未準備 */ }
    };
    const rad = Math.PI / 180;
    const mod360 = (x) => ((x % 360) + 360) % 360;
    const pad = (n, w) => String(Math.max(0, Math.round(n))).padStart(w, "0");

    const state = {
        range: RANGES.includes(START_RANGE) ? START_RANGE : 40,
        trail: true, airports: true, ground: true
    };
    let selected = null;        // 選んだ機体のユーザーID
    let plotted = [];           // 画面に描いた機影（クリックでの選択に使う）
    const tracks = new Map();   // ユーザーID -> 追尾情報
    let nextNo = 1;
    let lastSweep = null, lastAz = null, rotating = false, frame = 0, movedFrame = 0, lastFull = 0, lastTick = 0;

    /* ------------------------------------------------------------------ *
     *  自車（Type11）の取得
     * ------------------------------------------------------------------ */
    // GeoFSの新しい描画エンジン(v4)と古い描画エンジン(v3.9など)ではモデルの内部構造が違うので、両方に対応する
    function findNode(model, name) {
        if (model._nodesByName) {                                   // 新エンジン
            const n = model._nodesByName[name];
            return (n && n._runtimeNode) || null;
        }
        const old = model._runtime && model._runtime.nodesByName;   // 旧エンジン
        return (old && old[name]) || null;
    }

    function candidateModels(ac) {
        const list = [];
        const add = (w) => { if (w) list.push(w._model || w); };
        const parts = Object.values(ac.parts || {});
        parts.sort((a, b) => (b.name === "root") - (a.name === "root"));
        for (const p of parts) { add(p.object3d && p.object3d.model); add(p["3dmodel"]); }
        return list;
    }

    function getVehicle() {
        const ac = window.geofs && geofs.aircraft && geofs.aircraft.instance;
        if (!ac || !ac.parts || !ac.llaLocation) return null;
        for (const model of candidateModels(ac)) {
            if (VEHICLE_NODES.every(n => findNode(model, n))) return { ac, model, rn: findNode(model, SCREEN_NODE) };
        }
        return null;
    }

    function getScreenTexture(v) {
        // 新エンジン: 発光テクスチャがあり、法線マップが無いマテリアル
        for (const rp of v.rn.runtimePrimitives || []) {
            const m = rp.primitive && rp.primitive.material;
            if (m && m.emissiveTexture && !m.normalTexture) return m.emissiveTexture.texture || null;
        }
        // 旧エンジン: テクスチャは glTF の番号で並んでいる
        const all = v.model._rendererResources && v.model._rendererResources.textures;
        if (!all) return null;
        let index = 20;
        try {
            const mat = Object.values(v.model.gltf.materials).find(m => m.name === SCREEN_MATERIAL);
            index = mat.emissiveTexture.index;
        } catch (e) { /* glTF情報が解放済みなら既定の番号を使う */ }
        return all[index] || null;
    }

    // 画面ノードのローカル座標 -> ワールド座標
    function screenMatrix(v) {
        const M = Cesium.Matrix4, sg = v.model._sceneGraph;
        return sg ? M.multiply(sg._computedModelMatrix, v.rn._computedTransform, new M())
            : M.multiply(v.model._computedModelMatrix, v.rn.transformToRoot, new M());
    }

    /* ------------------------------------------------------------------ *
     *  他機の位置
     * ------------------------------------------------------------------ */
    function relative(from, lat, lon) {
        const p1 = from[0] * rad, p2 = lat * rad, dl = (lon - from[1]) * rad;
        const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
        const km = 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
        const brg = Math.atan2(Math.sin(dl) * Math.cos(p2),
            Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl)) / rad;
        return { km, brg: mod360(brg) };
    }

    // 遠方の機体は10秒ごとの地図用更新でしか届かず、lastUpdate に入らない。
    // GeoFSが受信したデータをここで控えておく（追加の通信はしない）
    const received = new WeakMap();     // ユーザー -> 最新の受信データ
    let updateHooked = false;
    function hookUpdates() {
        if (updateHooked || !multiplayer.User) return;
        updateHooked = true;
        const orig = multiplayer.User.prototype.update;
        multiplayer.User.prototype.update = function (data, fromMap) {
            if (data && data.co) received.set(this, data);
            try { receiveLink(this, data, fromMap); } catch (e) { /* 他人のデータの不備で止めない */ }
            return orig.apply(this, arguments);
        };
    }
    function latestData(u) {
        const a = u.lastUpdate, b = received.get(u);
        return a && b ? (b.ti > a.ti ? b : a) : a || b;
    }

    // 最後に届いた位置を、速度を使って現在時刻まで進める
    function currentPosition(u) {
        const d = latestData(u);
        if (!d || !Array.isArray(d.co) || !isFinite(d.co[0]) || !isFinite(d.co[1])) return null;
        const age = multiplayer.getServerTime() - d.ti;
        if (age > MAX_AGE_MS) return null;
        const t = Math.max(0, Math.min(age, 30000)) || 0;
        const ve = Array.isArray(d.ve) ? d.ve : [0, 0, 0];     // [緯度, 経度, 高度] 毎ミリ秒
        const lat = d.co[0] + (ve[0] || 0) * t, lon = d.co[1] + (ve[1] || 0) * t;
        return {
            lat, lon, alt: d.co[2] || 0,
            vn: (ve[0] || 0) * 1e3 * 111200,                    // 北向き m/s
            ve: (ve[1] || 0) * 1e3 * 111200 * Math.cos(lat * rad),
            kt: (d.st && d.st.as) || 0,
            gr: !!(d.st && d.st.gr)
        };
    }

    // st.gr はプレイヤーではギアの状態なので、接地の判定に使うのは実機交通(ADS-B)だけ
    function isOnGround(p, traffic, km) {
        if (traffic && p.gr) return true;
        if (p.kt >= 40) return false;
        let h;
        try { h = geofs.api.getFastTerrainElevation([p.lat, p.lon, 0]); } catch (e) { /* 地形未読込 */ }
        return typeof h === "number" && isFinite(h) && p.alt - h < (km < 40 ? 40 : 150);   // 遠方は地形が粗いので余裕を持たせる
    }

    // swept(方位) が true を返した機体だけ、画面上の位置を更新する
    function updateTracks(own, now, swept) {
        const users = (window.multiplayer && multiplayer.users) || {};
        for (const id of tracks.keys()) if (!users[id]) tracks.delete(id);

        for (const id in users) {
            const u = users[id];
            const p = currentPosition(u);
            const rel = p && relative(own, p.lat, p.lon);
            if (!rel || rel.km > TRACK_KM) { tracks.delete(id); continue; }
            if (!swept(rel.brg)) continue;

            let t = tracks.get(id);
            if (!t) {
                t = { no: nextNo, trail: [], trailAt: 0 };
                nextNo = nextNo >= 99 ? 1 : nextNo + 1;
                tracks.set(id, t);
            }
            if (now - t.trailAt > 4500) {
                if (t.p) t.trail.push([t.p.lat, t.p.lon]);
                if (t.trail.length > TRAIL_POINTS) t.trail.shift();
                t.trailAt = now;
            }
            t.p = p;
            t.at = now;
            t.traffic = !!u.isTraffic;
            t.onGround = isOnGround(p, t.traffic, rel.km);
            t.name = String(u.callsign || "").trim();
        }
    }

    (function countFrames() { frame++; requestAnimationFrame(countFrames); })();

    // 光の筋は、レーダーが回っている間だけ表示する（車両側の設定では、空中線を上げただけで出るため）
    let sweepModel = null, sweepNode = null;
    function showSweep() {
        const model = activeModel;
        if (!model || !REQUIRE_ANTENNA) return;
        try {
            if (sweepModel !== model) { sweepModel = model; sweepNode = model.getNode("sweep"); }
            if (sweepNode && sweepNode.show !== rotating) sweepNode.show = rotating;
        } catch (e) { /* 読み込み中 */ }
    }

    function radarTick(v, now) {
        const val = geofs.animation.values;
        const up = val.r11On > 0.5;
        const sweep = mod360(val.r11Sw || 0);           // 空中線が向いている真方位
        const prev = lastSweep === null ? sweep : lastSweep;
        const step = mod360(sweep - prev);
        lastSweep = sweep;

        // 回っているかどうかは車体の向きを除いた空中線の角度で見る
        const az = val.r11Az || 0;
        // 処理落ちで画面が止まっただけの時に「停止」と誤判定しないよう、経過時間でなくフレーム数で数える
        if (!up) rotating = false;
        else if (lastAz !== null && az !== lastAz) { rotating = true; movedFrame = frame; }
        else if (!geofs.pause && frame - movedFrame > 5) rotating = false;
        lastAz = az;

        const own = v.ac.llaLocation;
        if (rotating) {
            // 処理落ちで間が空いた時は、その間に1周したとみなして全機を更新する
            if (now - lastTick > 2500) updateTracks(own, now, () => true);
            else if (step > 0 && step < 180) updateTracks(own, now, (b) => mod360(b - prev) <= step);
        } else if (REQUIRE_ANTENNA) {
            tracks.clear();
        } else if (now - lastFull > 1000) {
            lastFull = now;
            updateTracks(own, now, () => true);
        }
        lastTick = now;
        return { up, sweep };
    }

    /* ------------------------------------------------------------------ *
     *  画面の描画
     * ------------------------------------------------------------------ */
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const g = cv.getContext("2d");

    // 右側のボタン（描画とクリック判定の両方で使う）
    const PX = 764, PW = 224;
    const buttons = [];
    RANGES.forEach((r, i) => buttons.push({
        x: PX + 10 + (i % 3) * 69, y: 96 + Math.floor(i / 3) * 44, w: 64, h: 38, text: String(r), size: 23,
        lit: () => state.range === r, act: () => { state.range = r; }, frame: true
    }));
    [["空港", "airports"], ["航跡", "trail"], ["地上", "ground"]].forEach(([text, key], i) => buttons.push({
        x: PX + 10 + i * 69, y: 188, w: 64, h: 34, text, size: 20,
        lit: () => state[key], act: () => { state[key] = !state[key]; }
    }));

    function text(s, x, y, size, color, align) {
        g.font = "600 " + size + "px " + FONT;
        g.fillStyle = color;
        g.textAlign = align || "left";
        g.fillText(s, x, y);
    }
    function box(x, y, w, h, stroke, fill, r) {
        g.beginPath();
        g.roundRect ? g.roundRect(x, y, w, h, r || 0) : g.rect(x, y, w, h);
        if (fill) { g.fillStyle = fill; g.fill(); }
        if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; g.stroke(); }
    }
    function toXY(km, brg) {
        const r = km / state.range * R;
        return [CX + r * Math.sin(brg * rad), CY - r * Math.cos(brg * rad)];
    }

    function drawScope() {
        g.fillStyle = "#02130f";
        g.beginPath(); g.arc(CX, CY, R, 0, 7); g.fill();
        g.lineWidth = 2;
        for (let i = 1; i <= 4; i++) {
            g.strokeStyle = i === 4 ? COL.green : COL.dim;
            g.beginPath(); g.arc(CX, CY, R * i / 4, 0, 7); g.stroke();
        }
        g.strokeStyle = COL.dim;
        g.beginPath();
        g.moveTo(CX - R, CY); g.lineTo(CX + R, CY); g.moveTo(CX, CY - R); g.lineTo(CX, CY + R);
        g.stroke();
        g.strokeStyle = COL.green;
        g.beginPath();
        for (let a = 0; a < 360; a += 10) {
            const l = a % 30 ? 10 : 20, s = Math.sin(a * rad), c = Math.cos(a * rad);
            g.moveTo(CX + R * s, CY - R * c); g.lineTo(CX + (R - l) * s, CY - (R - l) * c);
        }
        g.stroke();
        for (let a = 0; a < 360; a += 30) {
            text(pad(a, 3), CX + (R + 19) * Math.sin(a * rad), CY - (R + 15) * Math.cos(a * rad) + 6, 17, COL.green, "center");
        }
        for (let i = 1; i < 4; i++) text(String(state.range * i / 4), CX + 5, CY - R * i / 4 + 20, 17, COL.green);
    }

    let airportCache = { key: "", list: [] };
    function nearbyAirports(own) {
        const key = own[0].toFixed(1) + "," + own[1].toFixed(1) + "," + state.range;
        if (airportCache.key !== key) {
            const all = geofs.mainAirportList || {}, list = [];
            for (const id in all) {
                if (Math.abs(all[id][0] - own[0]) > 4) continue;
                const rel = relative(own, all[id][0], all[id][1]);
                if (rel.km < state.range * 1.2) list.push([id, all[id][0], all[id][1], rel.km]);
            }
            list.sort((a, b) => a[3] - b[3]);
            airportCache = { key, list: list.slice(0, 40) };
        }
        return airportCache.list;
    }

    function drawTargets(own, now) {
        const list = [];
        for (const [id, t] of tracks) {
            const rel = relative(own, t.p.lat, t.p.lon);
            if (rel.km > state.range || (t.onGround && !state.ground && id !== selected)) continue;
            list.push({ id, t, km: rel.km, brg: rel.brg, xy: toXY(rel.km, rel.brg) });
        }
        // 選んだ機体を先頭にして、ラベルと一覧に必ず出るようにする
        // 次に、撃てる相手を優先する
        list.forEach(x => { x.sel = x.id === selected; x.foe = canShoot(x.id, x.t.p.lat, x.t.p.lon); });
        list.sort((a, b) => b.sel - a.sel || b.foe - a.foe || a.km - b.km);
        plotted = list;

        g.save();
        g.beginPath(); g.arc(CX, CY, R - 1, 0, 7); g.clip();

        if (state.airports) {
            nearbyAirports(own).forEach(([id, lat, lon], i) => {
                const rel = relative(own, lat, lon);
                if (rel.km > state.range) return;
                const [x, y] = toXY(rel.km, rel.brg);
                g.strokeStyle = COL.faint; g.lineWidth = 2;
                g.beginPath(); g.moveTo(x - 6, y); g.lineTo(x + 6, y); g.moveTo(x, y - 6); g.lineTo(x, y + 6); g.stroke();
                if (i < 14) text(id, x + 8, y - 5, 14, COL.faint);
            });
        }

        const used = list.map(({ xy }) => [xy[0] - 9, xy[1] - 9, 18, 18]);
        const hits = (a) => used.some(b => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]);

        const inScope = ([bx, by, bw, bh]) => [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]]
            .every(([px, py]) => Math.hypot(px - CX, py - CY) < R);

        list.forEach(({ t, sel, foe, xy: [x, y] }, i) => {
            const color = foe ? COL.foe : sel ? COL.pick : t.traffic ? COL.orange : t.onGround ? COL.green : COL.cyan;
            // 光の筋が通った直後が一番明るく、次に通るまで少しずつ暗くなる
            const fade = rotating && !sel ? Math.max(0.4, 1 - (now - t.at) / 10000) : 1;

            if (state.trail && !t.onGround) {
                g.fillStyle = color;
                t.trail.forEach(([lat, lon], k) => {
                    const rel = relative(own, lat, lon);
                    const [tx, ty] = toXY(rel.km, rel.brg);
                    g.globalAlpha = fade * 0.6 * (k + 1) / t.trail.length;
                    g.beginPath(); g.arc(tx, ty, 2.5, 0, 7); g.fill();
                });
            }
            g.globalAlpha = fade;
            g.strokeStyle = color; g.lineWidth = 2.5;

            // 速度ベクトル: 60秒後の位置（長さは制限）
            const len = Math.hypot(t.p.vn, t.p.ve);
            if (len > 3 && !t.onGround) {
                const px = Math.max(16, Math.min(70, len * 60 / 1000 / state.range * R)) / len;
                const ex = t.p.ve * px, ey = -t.p.vn * px, k = 8 / Math.hypot(ex, ey);
                g.beginPath(); g.moveTo(x + ex * k, y + ey * k); g.lineTo(x + ex, y + ey); g.stroke();
            }
            g.beginPath();
            g.moveTo(x, y - 8); g.lineTo(x + 8, y); g.lineTo(x, y + 8); g.lineTo(x - 8, y); g.closePath();
            g.stroke();

            if (sel) { g.strokeStyle = COL.pick; g.strokeRect(x - 15, y - 15, 30, 30); }

            if (i < 20) {
                const l1 = pad(t.no, 2) + " " + Array.from(t.name).slice(0, 12).join("");
                const l2 = pad(t.p.alt * 3.28084 / 100, 3) + " " + Math.round(t.p.kt) + "kt";
                g.font = "600 18px " + FONT;
                const w = Math.max(g.measureText(l1).width, g.measureText(l2).width), h = 38;
                const gap = sel ? 20 : 12;
                const spots = [[gap, 4], [gap, -h - 4], [-w - gap, 4], [-w - gap, -h - 4]]
                    .map(([dx, dy]) => [x + dx, y + dy, w, h]).filter(b => !hits(b));
                const spot = spots.find(inScope) || spots[0];
                if (spot) {
                    used.push(spot);
                    text(l1, spot[0], spot[1] + 16, 18, color);
                    text(l2, spot[0], spot[1] + 35, 18, color);
                }
            }
            g.globalAlpha = 1;
        });
        g.restore();

        g.fillStyle = COL.text;
        g.beginPath(); g.arc(CX, CY, 6, 0, 7); g.fill();
        return list;
    }

    function drawPanels(list, radar) {
        box(PX, 57, PW, 176, COL.line, COL.panel);
        text("表示範囲 km", PX + 12, 84, 20, COL.cyan);
        for (const b of buttons) {
            const lit = b.lit();
            box(b.x, b.y, b.w, b.h, lit && b.frame ? COL.green : COL.line, lit ? COL.on : COL.bg, 3);
            text(b.text, b.x + b.w / 2, b.y + b.h / 2 + b.size * 0.36, b.size, lit ? COL.text : COL.faint, "center");
        }

        box(PX, 245, PW, 340, COL.line, COL.panel);
        text("一覧", PX + 12, 272, 20, COL.cyan);
        text("方位", PX + 110, 272, 17, COL.faint, "right");
        text("距離", PX + 160, 272, 17, COL.faint, "right");
        text("高度", PX + 212, 272, 17, COL.faint, "right");
        list.slice(0, 6).forEach(({ t, sel, foe, km, brg }, i) => {
            const y = 305 + i * 32, ink = foe ? COL.foe : COL.text;
            if (sel) box(PX + 6, y - 23, PW - 12, 30, COL.pick, null, 3);
            text(pad(t.no, 2), PX + 14, y, 21, foe ? COL.foe : sel ? COL.pick : t.traffic ? COL.orange : t.onGround ? COL.green : COL.cyan);
            text(pad(Math.round(brg) % 360, 3), PX + 110, y, 21, ink, "right");
            text(km < 10 ? km.toFixed(1) : String(Math.round(km)), PX + 160, y, 21, ink, "right");
            text(pad(t.p.alt * 3.28084 / 100, 3), PX + 212, y, 21, ink, "right");
        });
        if (!list.length) text("探知なし", PX + PW / 2, 340, 21, COL.faint, "center");
        g.strokeStyle = COL.line; g.beginPath(); g.moveTo(PX + 10, 481); g.lineTo(PX + PW - 10, 481); g.stroke();
        const w = window.weather || {};
        [["探知数", list.length + " 機"],
         ["風向", pad(mod360(w.currentWindDirection || 0), 3)],
         ["風速", pad(w.currentWindSpeedMs || 0, 2) + " m/s"]].forEach(([k, val], i) => {
            text(k, PX + 14, 508 + i * 30, 19, COL.cyan);
            text(val, PX + 212, 508 + i * 30, 19, COL.text, "right");
        });

        box(PX, 597, PW, 166, COL.line, COL.panel);
        text("状態", PX + 12, 624, 20, COL.cyan);
        const v = geofs.animation.values, online = !!multiplayer.started;
        const cars = nearby(samCars, geofs.aircraft.instance.llaLocation).length;
        [["レーダー", rotating ? "捜索" : radar.up ? "停止" : v.r11El > 0.5 ? "展開中" : "格納", rotating],
         ["通信", online ? "正常" : "切", online],
         ["SAM", !cars ? "なし" : sendingTarget() ? "送信" : "待機", !!(cars && sendingTarget())]].forEach(([k, val, ok], i) => {
            const y = 636 + i * 42, c = ok ? COL.green : COL.orange;
            text(k, PX + 14, y + 24, 20, COL.text);
            box(PX + 130, y, 84, 33, c, COL.bg, 3);
            text(val, PX + 172, y + 24, 20, c, "center");
        });
    }

    function drawOff(radar) {
        plotted = [];
        g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
        text("OFF", W / 2, 370, 90, COL.dim, "center");
        const raising = !radar.up && geofs.animation.values.r11El > 0.5;
        text(damage && damage.burn ? "被弾" : raising ? "空中線 移動中" : radar.up ? "Z で空中線を回すと ON" : "X で空中線を展開、Z で回すと ON", W / 2, 440, 28, COL.faint, "center");
    }

    function draw(v, radar, now) {
        g.globalAlpha = 1;
        g.fillStyle = COL.bg; g.fillRect(0, 0, W, H);
        if ((REQUIRE_ANTENNA && !rotating) || (damage && damage.burn)) { drawOff(radar); return; }
        g.fillStyle = COL.head; g.fillRect(0, 0, W, 40);
        text("空域表示", 16, 29, 23, COL.text);
        text("実況", 200, 29, 23, COL.green);
        text("北上 " + state.range + "km", W - 16, 29, 23, COL.cyan, "right");
        drawScope();
        const list = drawTargets(v.ac.llaLocation, now);
        drawPanels(list, radar);
    }

    // 画面テクスチャの「空域表示」の部分だけを書き換える
    function upload(tex) {
        const k = tex.width / ATLAS;
        let src = cv;
        if (k !== 1) {      // テクスチャが縮小されて読み込まれた場合
            src = upload.tmp || (upload.tmp = document.createElement("canvas"));
            src.width = Math.round(W * k); src.height = Math.round(H * k);
            src.getContext("2d").drawImage(cv, 0, 0, src.width, src.height);
        }
        tex.copyFrom({ source: src, xOffset: 0, yOffset: 0 });
        tex.generateMipmap();
    }

    /* ------------------------------------------------------------------ *
     *  操作: 画面のボタンや機影をクリック / キー
     * ------------------------------------------------------------------ */
    function cameraNear(v) {
        const c = geofs.camera && geofs.camera.lla, a = v.ac.llaLocation;
        if (!c) return true;
        return relative(a, c[0], c[1]).km < 0.03 && Math.abs(c[2] - a[2]) < 30;
    }

    // ウィンドウ座標 -> 画面上のピクセル座標（画面の外なら null）
    function screenPixel(v, ev) {
        const C = window.Cesium, scene = geofs.api.viewer.scene, rect = scene.canvas.getBoundingClientRect();
        // 描画領域がCSSで拡大されていても合うように、Cesium側の座標へ直す
        const px = new C.Cartesian2(
            (ev.clientX - rect.left) * scene.canvas.clientWidth / rect.width,
            (ev.clientY - rect.top) * scene.canvas.clientHeight / rect.height);
        const ray = scene.camera.getPickRay(px);
        if (!ray) return null;
        const M = C.Matrix4, V = C.Cartesian3;
        const inv = M.inverse(screenMatrix(v), new M());
        const o = M.multiplyByPoint(inv, ray.origin, new V());
        const d = M.multiplyByPointAsVector(inv, ray.direction, new V());
        const tl = new V(...QUAD.tl);
        const ex = V.subtract(new V(...QUAD.tr), tl, new V()), ey = V.subtract(new V(...QUAD.bl), tl, new V());
        const n = V.cross(ex, ey, new V());
        const t = V.dot(V.subtract(tl, o, new V()), n) / V.dot(d, n);
        if (!(t > 0) || t * V.magnitude(d) > 3) return null;    // 3m以内から見ている時だけ
        const hit = V.subtract(V.add(o, V.multiplyByScalar(d, t, new V()), new V()), tl, new V());
        const x = V.dot(hit, ex) / V.dot(ex, ex) * W, y = V.dot(hit, ey) / V.dot(ey, ey) * H;
        return x >= 0 && y >= 0 && x <= W && y <= H ? [x, y] : null;
    }

    let down = null;
    document.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; }, true);
    document.addEventListener("pointerup", (e) => {
        if (!down || e.button || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
        if (e.target.closest && e.target.closest("button, a, input, .geofs-ui-bottom, .geofs-list, .control-pad")) return;
        try {
            const v = getVehicle();
            const p = v && screenPixel(v, e);
            const b = p && buttons.find(q => p[0] >= q.x - 3 && p[0] <= q.x + q.w + 3 && p[1] >= q.y - 3 && p[1] <= q.y + q.h + 3);
            if (b) { b.act(); lastDraw = 0; return; }
            // 機影のクリックで選択／解除
            const hit = p && plotted.map(q => ({ q, d: Math.hypot(q.xy[0] - p[0], q.xy[1] - p[1]) })).sort((m, n) => m.d - n.d)[0];
            if (hit && hit.d < 22) select(selected === hit.q.id ? null : hit.q.id);
        } catch (err) { log("クリック判定エラー", err); }
    }, true);

    document.addEventListener("keydown", (e) => {
        if (!RANGE_KEY || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key.toLowerCase() !== RANGE_KEY.toLowerCase()) return;
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
        if (!/^FireControl/.test(geofs.camera && geofs.camera.currentModeName) || !getVehicle()) return;
        state.range = RANGES[(RANGES.indexOf(state.range) + 1) % RANGES.length];
        lastDraw = 0;
    });

    /* ------------------------------------------------------------------ *
     *  メインループ
     * ------------------------------------------------------------------ */
    // うまく動かない時の診断。後部席にいるのに車両が見つからない時に自動で出る（Alt+Shift+U でも出せる）
    function diagnose() {
        const out = [], put = (k, f) => { let x; try { x = f(); } catch (e) { x = "エラー: " + e.message; } out.push(k + ": " + x); };
        const ac = geofs.aircraft.instance;
        put("アドオン", () => "2.14" + " 被弾の影響=" + HIT_EFFECT);
        put("GeoFS", () => geofs.version + " / Cesium " + Cesium.VERSION + " / " + location.host + location.pathname + location.search);
        put("ブラウザ", () => navigator.userAgent);
        put("機体", () => ac.aircraftRecord.name + " / ID " + ac.aircraftRecord.id + " / " + ac.fullPath);
        put("カメラ", () => geofs.camera.currentModeName);
        put("パーツ", () => Object.keys(ac.parts).join(","));
        put("rootモデル", () => JSON.stringify(ac.parts.root.gltf2model || ac.parts.root.model));
        const models = candidateModels(ac);
        put("モデル数", () => models.length);
        models.slice(0, 3).forEach((m, i) => {
            put("モデル" + i, () => "ready=" + m.ready + " 新=" + !!m._nodesByName + " 旧=" + !!m._runtime + " 項目=" + Object.keys(m).slice(0, 40).join(","));
            put("ノード" + i, () => Object.keys(m._nodesByName || (m._runtime && m._runtime.nodesByName) || {}).slice(0, 30).join(","));
        });
        put("リンク", () => "送信フック=" + sendHooked + " 送信中=" + JSON.stringify(outgoing) + " 導入者=" + [...members.keys()].filter(isMember).length + " SAM=" + samCars.size + " レーダー=" + radars.size + " 自分を狙う車両=" + lockers.size);
        put("発射機", () => aimText + " 自動=" + autoTurret + " 車両=" + ((samOf(ac) || {}).id || "対象外") + " 角度=" + JSON.stringify(samOf(ac) ? ac.definition[samOf(ac).state] || null : null));
        put("車両の検出", () => !!getVehicle());
        put("画面テクスチャ", () => { const v = getVehicle(), t = v && getScreenTexture(v); return t ? t.width + "x" + t.height : "なし"; });
        return out.join("\n");
    }
    function showDiagnosis() {
        const old = document.getElementById("type11-radar-diag");
        if (old) old.remove();
        const box = document.createElement("div");
        box.id = "type11-radar-diag";
        box.style.cssText = "position:fixed;left:50%;top:60px;transform:translateX(-50%);z-index:99999;width:min(640px,90vw);padding:12px;background:#0b1b20;color:#d6e6e2;border:2px solid #f5a92e;border-radius:6px;font:13px sans-serif;";
        const title = document.createElement("div");
        title.textContent = "Type11 レーダー: 診断結果（この内容をコピーして送ってください）";
        const area = document.createElement("textarea");
        area.readOnly = true;
        area.value = diagnose();
        area.style.cssText = "width:100%;height:220px;margin:8px 0;box-sizing:border-box;background:#020b0e;color:#d6e6e2;font:12px monospace;";
        const mk = (label, fn) => {
            const b = document.createElement("button");
            b.textContent = label;
            b.style.cssText = "margin-right:8px;padding:6px 14px;cursor:pointer;";
            b.onclick = fn;
            return b;
        };
        box.append(title, area,
            mk("コピー", () => { area.select(); document.execCommand("copy"); }),
            mk("閉じる", () => box.remove()));
        document.body.appendChild(box);
        console.log("[Type11 Live Radar] 診断\n" + area.value);
    }
    document.addEventListener("keydown", (e) => {
        if (e.altKey && e.shiftKey && e.code === "KeyU") showDiagnosis();
    });
    /* ------------------------------------------------------------------ *
     *  データリンク: レーダー車 -> 近くの SAM（SAM Car / SAM Track）
     *  GeoFSが約1秒ごとに送っている自分の状態(st)に、t11 という項目を足して送る。
     *  GeoFSのサーバーはそれを周りのプレイヤーへそのまま中継する。通信の回数は増えない。
     *    レーダー車: { v:1, k:"r", t:{ i:ID, n:名前, a:機体名, p:[緯度,経度,高度m], w:[毎ミリ秒の変化], s:速度kt, m:時刻 } }
     *    SAM       : { v:1, k:"s", a:受信中の目標ID, f:[発射の情報] }
     *    搭載機    : { v:1, k:"a", a:ロックした相手のID, q:残っているミサイル(ビット), f:[発射の情報] }
     *    その他    : { v:1, k:"p" }
     *  g:1 = 地上車両に乗っている(2.12以降), b:1 = 炎上している
     *  どれにも x:1 と e:(命中の影響を受ける設定なら1) が付く。x は「このアドオン(2.5以降)を入れている」という印で、ミサイルはこの印がある相手にしか撃てない
     * ------------------------------------------------------------------ */
    const LINK_LIFE_MS = 8000;          // この時間データが来なければ途絶とみなす
    let outgoing = null;
    const samCars = new Map();          // SAM のユーザーID -> { at, ack }
    const members = new Map();          // このアドオンを入れている人のユーザーID -> { at: 最後に印が届いた時刻, effect: 命中の影響を受ける設定か }
    const MEMBER_LIFE_MS = 35000;       // 遠くの人の印は約10秒ごとにしか届かない
    const isMember = (id) => Date.now() - ((members.get(String(id)) || {}).at || 0) < MEMBER_LIFE_MS;
    const takesHit = (id) => isMember(id) && members.get(String(id)).effect;
    const sendingTarget = () => !!outgoing && outgoing.k === "r";
    const radars = new Map();           // レーダー車のユーザーID -> { at, target }

    const userName = (u) => String(u.callsign || (u.lastUpdate && u.lastUpdate.cs) || "").trim() || "(名前なし)";
    function aircraftName(u) {
        const d = latestData(u), info = d && geofs.aircraftList && geofs.aircraftList[d.ac];
        const n = (info && info.name) || u.aircraftName;
        return !n || n === "unknown" ? "機種不明" : String(n);
    }

    let sendHooked = false;
    function hookSend() {
        if (sendHooked) return;
        const isUpdate = (url) => /\/update(\?|$)/.test(String(url));
        if (geofs.ajax && geofs.ajax.post) {
            const orig = geofs.ajax.post;
            geofs.ajax.post = function (url, data) {
                if (outgoing && isUpdate(url) && data && data.st) data.st.t11 = withState(outgoing);
                return orig.apply(this, arguments);
            };
        } else if (window.$ && $.ajaxPrefilter) {
            $.ajaxPrefilter((o) => {
                if (!outgoing || !isUpdate(o.url) || typeof o.data !== "string") return;
                try { const d = JSON.parse(o.data); if (d.st) { d.st.t11 = withState(outgoing); o.data = JSON.stringify(d); } } catch (e) { /* JSONでなければ触らない */ }
            });
        } else return;
        sendHooked = true;
    }

    // 他のプレイヤーから届くデータなので、形を確かめてから使う
    const numbers = (a, n) => Array.isArray(a) && a.length === n && a.every(x => typeof x === "number" && isFinite(x));
    const linkTimes = new WeakMap();    // ユーザー -> 最後に使ったデータの時刻
    function receiveLink(user, data, fromMap) {
        const m = data && data.st && data.st.t11, id = String(user.id);
        if ((!m || m.v !== 1) && fromMap) return;
        if (!m || m.v !== 1) { samCars.delete(id); radars.delete(id); members.delete(id); lockers.delete(id); carriers.delete(id); return; }
        const fresh = !(linkTimes.get(user) >= data.ti);        // 古いデータの再受信では変えない
        if (fresh) { linkTimes.set(user, data.ti); noteLock(id, m); receiveFlare(id, m); }
        if (m.x === 1) {
            const old = members.get(id);
            members.set(id, { at: Date.now(), effect: m.e === 1, ground: fresh || !old ? m.g === 1 : old.ground, burn: fresh || !old ? m.b === 1 : old.burn });
            if (m.b === 1) startMissileLoop();
        }
        if (m.k !== "a") carriers.delete(id);
        else if (fresh) {
            const conf = STRIKE_LIST.find(x => x.id === String(data.ac));
            if (conf) carriers.set(id, { at: Date.now(), mask: m.q | 0, conf });
            if (m.f) receiveShots(id, data, m.f, "agm");
        }
        if (m.k !== "s") samCars.delete(id);
        if (m.k !== "r") radars.delete(id);
        const last = samCars.get(id) || radars.get(id);
        if (last && last.ti >= data.ti) return;         // 古いデータの再受信
        if (m.k === "s") {
            samCars.set(id, { at: Date.now(), ti: data.ti, ack: String(m.a || "") });
            if (m.f) receiveShots(id, data, m.f, "sam");
        } else if (m.k === "r" && m.t && numbers(m.t.p, 3) && numbers(m.t.w, 3) && isFinite(m.t.m)
            && Math.abs(m.t.p[0]) <= 90 && Math.abs(m.t.p[1]) <= 180) {
            radars.set(id, { at: Date.now(), ti: data.ti, target: {
                id: String(m.t.i).slice(0, 24), name: String(m.t.n || "").slice(0, 24), aircraft: String(m.t.a || "").slice(0, 40),
                p: m.t.p, w: m.t.w, kt: Number(m.t.s) || 0, time: Number(m.t.m)
            } });
        }
    }

    // 送受信の相手を、近い順に返す
    function nearby(map, own) {
        const list = [];
        for (const [id, info] of map) {
            const u = multiplayer.users && multiplayer.users[id], p = u && currentPosition(u);
            if (!p || Date.now() - info.at > LINK_LIFE_MS) { map.delete(id); continue; }
            const km = relative(own, p.lat, p.lon).km;
            if (km <= LINK_KM) list.push({ id, user: u, info, km });
        }
        return list.sort((a, b) => a.km - b.km);
    }

    // 今ミサイルで撃てる相手か: このアドオンを入れていて、射程内にいる（味方の SAM は除く）
    // 射程は近くの SAM Car / SAM Track から測る。いなければ自分の位置から測る
    let shooterCache = { at: 0, list: [] };
    function canShoot(id, lat, lon) {
        if (!isMember(id) || samCars.has(id)) return false;
        const now = Date.now(), own = geofs.aircraft.instance.llaLocation;
        if (now - shooterCache.at > 500) {
            const armed = nearby(samCars, own).map(c => ({ d: latestData(c.user), p: currentPosition(c.user) }))
                .filter(c => c.p && SAM_LIST.some(x => x.missile && x.id === String(c.d.ac)));
            shooterCache = { at: now, list: armed.length ? armed.map(c => [c.p.lat, c.p.lon]) : [own] };
        }
        return shooterCache.list.some(q => relative(q, lat, lon).km <= MISSILE.maxKm);
    }

    // レーダー車が送る内容を作る。レーダーが回っていて、選んだ機体を探知している間だけ
    function buildTarget() {
        const u = selected && tracks.has(selected) && multiplayer.users[selected];
        const p = u && currentPosition(u);
        if (!p || (REQUIRE_ANTENNA && !rotating)) return null;
        const w = latestData(u).ve;
        return { v: 1, x: 1, e: +HIT_EFFECT, k: "r", t: {
            i: selected, n: userName(u).slice(0, 24), a: aircraftName(u).slice(0, 40),
            p: [+p.lat.toFixed(6), +p.lon.toFixed(6), Math.round(p.alt)], w: numbers((w || []).slice(0, 3), 3) ? w.slice(0, 3) : [0, 0, 0],
            s: Math.round(p.kt), m: Math.round(multiplayer.getServerTime())
        } };
    }

    /* ------------------------------------------------------------------ *
     *  SAM 側: 届いた目標情報の表示
     * ------------------------------------------------------------------ */
    function el(tag, props, ...children) {
        const e = Object.assign(document.createElement(tag), props || {});
        e.append(...children);
        return e;
    }

    // 乗っている車両が SAM なら、その設定(SAM_LIST の1つ)を返す
    function samOf(ac) {
        const rec = ac && ac.aircraftRecord;
        if (!rec) return null;
        const root = ac.parts && ac.parts.root;
        const url = String((root && ((root.gltf2model && root.gltf2model.url) || root.model)) || "");
        return SAM_LIST.find(x => x.id === String(rec.id)) || SAM_LIST.find(x => x.name.test(rec.name || "") || x.url.test(url)) || null;
    }

    let hud = null, hudTarget = null;
    const keyText = (key, plus) => key ? " [" + (plus || "") + key.toUpperCase() + "]" : "";
    const fireKeyText = keyText(FIRE_KEY);
    function buildHud() {
        const css = "position:fixed;z-index:60;pointer-events:none;color:#d6e6e2;font-family:" + FONT.replace(/"/g, "'") + ";";
        const line = () => el("div", { style: "display:flex;justify-content:space-between;gap:14px;" });
        hud = {
            box: el("div", { style: css + "left:16px;top:60px;width:250px;padding:10px 12px;background:rgba(11,27,32,.88);border:1px solid #1d4a4c;border-radius:6px;font-size:14px;line-height:1.7;" }),
            title: el("div", { style: "font-weight:600;" }),
            name: el("div", { style: "font-size:17px;font-weight:600;overflow-wrap:anywhere;" }),
            rows: ["方位", "距離", "高度", "速度", "仰角", "発射機"].map(k => { const d = line(), val = el("span"); d.append(el("span", { textContent: k, style: "color:#4fb8dc;" }), val); return { d, val }; }),
            mark: el("div", { style: css + "display:none;transform:translate(-50%,-22px);text-align:center;font-size:13px;font-weight:600;color:#f5a92e;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;" }),
            markText: el("div"),
            arm: el("div", { style: "display:none;margin-top:8px;padding-top:8px;border-top:1px solid #1d4a4c;" }),
            armCount: el("span"), armRelease: el("button", { type: "button", textContent: "解除" + keyText(STRIKE_KEY, "Shift+"),
                style: "display:none;pointer-events:auto;cursor:pointer;margin-top:6px;padding:3px 10px;border:1px solid #1d4a4c;border-radius:4px;background:#0b1b20;color:#d6e6e2;font:13px sans-serif;" }),
            armText: el("div", { style: "font-weight:600;" }),
            armButton: el("button", { type: "button", textContent: "発射" + fireKeyText,
                style: "pointer-events:auto;cursor:pointer;padding:4px 14px;border:1px solid #f5a92e;border-radius:4px;background:#3a1d12;color:#ffd9a0;font:600 14px sans-serif;" })
        };
        hud.armButton.addEventListener("click", () => { hud.armButton.blur(); if (strike) strikeKey(false); else requestFire(); });
        hud.armRelease.addEventListener("click", () => { hud.armRelease.blur(); strikeKey(true); });
        hud.arm.append(el("div", { style: "display:flex;justify-content:space-between;align-items:center;" }, hud.armCount, hud.armButton), hud.armText, hud.armRelease);
        hud.mark.append(hud.markBox = el("div", { style: "width:40px;height:40px;margin:0 auto 2px;border:2px solid #f5a92e;box-sizing:border-box;" }), hud.markText);
        hud.box.append(hud.title, hud.name, ...hud.rows.map(x => x.d), hud.arm);
        document.body.append(hud.box, hud.mark);
        (function follow() {
            try { aimTurret(); } catch (e) { if (!aimFailed) { aimFailed = true; console.error("[Type11 Live Radar] 発射機", e); } }
            try { placeMark(); } catch (e) { hud.mark.style.display = "none"; }
            requestAnimationFrame(follow);
        })();
    }

    function predicted(t) {
        const age = Math.max(0, Math.min(multiplayer.getServerTime() - t.time, 15000));
        return t.p.map((x, i) => x + t.w[i] * age);
    }

    // 目標の方向に四角い枠を重ねる
    function placeMark() {
        const shown = hudTarget || (strike && strike.cand);
        if (!shown) { hud.mark.style.display = "none"; return; }
        const color = strike && hudTarget ? COL.foe : COL.orange;       // 対地ミサイル: 点線 = ロックできる相手, 赤 = ロック中
        hud.mark.style.color = hud.markBox.style.borderColor = color;
        hud.markBox.style.borderStyle = hudTarget ? "solid" : "dashed";
        const C = Cesium, scene = geofs.api.viewer.scene, [lat, lon, alt] = predicted(shown);
        const pos = C.Cartesian3.fromDegrees(lon, lat, alt), cam = scene.camera;
        const front = C.Cartesian3.dot(C.Cartesian3.subtract(pos, cam.positionWC, new C.Cartesian3()), cam.directionWC) > 0;
        const project = C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates;
        const q = front && project(scene, pos), rect = scene.canvas.getBoundingClientRect();
        const kx = rect.width / scene.canvas.clientWidth, ky = rect.height / scene.canvas.clientHeight;
        const ok = q && q.x > 0 && q.y > 0 && q.x < scene.canvas.clientWidth && q.y < scene.canvas.clientHeight;
        hud.mark.style.display = ok ? "" : "none";
        if (ok) { hud.mark.style.left = rect.left + q.x * kx + "px"; hud.mark.style.top = rect.top + q.y * ky + "px"; }
    }

    /* ------------------------------------------------------------------ *
     *  SAM 側: 発射機を目標へ向ける
     *  車両(aircraft.json)の制御は、ACCES(Z) がONの間は発射機をその角度で固定する。
     *  自動の間だけ ACCES をONにして、固定されている角度(a = 左右, e = 仰角)を目標へ少しずつ動かす。
     *  旋回の速さと動く範囲は、車両側の設定と同じにしてある
     * ------------------------------------------------------------------ */
    const TURRET_SPEED = 45, EL_MIN = -3;       // 度/秒, 度（どの車両も同じ）
    const half = (x) => x - 360 * Math.round(x / 360);      // -180〜180 にそろえる
    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
    let autoTurret = AUTO_TURRET, engaged = null, aimFailed = false, aimedAt = 0, aimText = "";

    function releaseTurret() {
        if (!engaged) return;
        const acc = window.controls && controls.accessories;
        if (acc && acc.target > 0) acc.target = engaged.lock;       // 自動にする前の状態へ戻す
        engaged.ang.a = half(engaged.ang.a || 0);                   // 何周も回っていた分を戻さないようにする
        engaged = null;
    }

    const loftOf = (meters) => LOFT.maxDeg * clamp((meters / 1000 - LOFT.minKm) / (LOFT.maxKm - LOFT.minKm), 0, 1);     // 距離の補正(度)

    // 発射機を向ける角度を、車体から見た値(右が+、上が+)で返す。車体の傾きも計算に入れる
    //   az, el : 距離の補正を足した向き / direct : 補正なしで目標を向く仰角
    // 返す el は砲架の仰角。発射管が砲架より上を向いている車両では、その分(tilt)を引く
    function aimAngles(ac, sam, [lat, lon, alt]) {
        const C = Cesium, own = ac.llaLocation, tilt = (sam.missile && sam.missile.tilt) || 0;
        const toLocal = C.Matrix4.inverseTransformation(
            C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(own[1], own[0], own[2])), new C.Matrix4());
        const d = C.Matrix4.multiplyByPoint(toLocal, C.Cartesian3.fromDegrees(lon, lat, alt), new C.Cartesian3());   // 東, 北, 上 (m)
        const toBody = (x, y, z) => {
            const v = ac.object3d.getWorldFrame().map((axis, i) => axis[0] * x + axis[1] * y + axis[2] * z - sam.origin[i]);
            return { az: Math.atan2(v[0], v[1]) / rad, el: Math.atan2(v[2], Math.hypot(v[0], v[1])) / rad - tilt };
        };
        const flat = Math.hypot(d.x, d.y) || 1e-6, dist = Math.hypot(flat, d.z);
        const loft = loftOf(dist);
        const up = Math.atan2(d.z, flat), raised = Math.max(up, Math.min(up + loft * rad, 89 * rad));
        const k = dist * Math.cos(raised) / flat;
        const want = toBody(d.x * k, d.y * k, dist * Math.sin(raised));
        want.direct = toBody(d.x, d.y, d.z).el;
        return want;
    }

    // 車両側の制御(animations の function は文字列)から、左右の制限を外す
    function unlockTurret(ac, sam) {
        if (!sam.unlock) return;
        const [from, to] = sam.unlock;
        for (const part of Object.values(ac.parts || {})) for (const a of part.animations || []) {
            if (typeof a.function === "string" && a.function.includes(from) && !a.function.includes(to)) a.function = a.function.replace(from, to);
        }
    }

    // 毎フレーム呼ばれる
    function aimTurret() {
        if (damage && damage.burn) { aimedAt = performance.now(); return; }
        const ac = geofs.aircraft && geofs.aircraft.instance, acc = window.controls && controls.accessories;
        const sam = samOf(ac), ang = sam && ac.definition && ac.definition[sam.state];
        const fl = typeof flight === "undefined" ? {} : flight;
        const replay = (fl.recorder && fl.recorder.playing) || (fl.sharing && fl.sharing.on);
        if (engaged && engaged.ang !== ang) releaseTurret();        // 車両を乗り換えた
        if (!hudTarget || !ang || !acc || replay) { releaseTurret(); aimText = ""; return; }
        if (engaged && !(acc.target > 0)) { releaseTurret(); autoTurret = false; }   // 自動の途中で Z が押された
        if (!autoTurret) { releaseTurret(); aimText = "手動" + (TURRET_KEY ? "（" + TURRET_KEY.toUpperCase() + " で自動）" : ""); return; }

        const now = performance.now();
        if (!engaged) {
            unlockTurret(ac, sam);
            engaged = { ang, lock: acc.target > 0 ? acc.target : 0 };
            aimedAt = now;
        }
        acc.target = 1;
        const dt = Math.min((now - aimedAt) / 1000, 0.1);
        aimedAt = now;
        if (geofs.pause) return;

        const want = aimAngles(ac, sam, predicted(hudTarget)), cur = ang.a || 0;
        const outside = Math.abs(want.az) > sam.az;
        // 真後ろ付近では、左右の端を行ったり来たりしないように今向いている側を使う
        const side = Math.abs(want.az) > 170 && cur ? Math.sign(cur) : Math.sign(want.az);
        const az = outside ? side * sam.az : want.az;
        const elMax = sam.elMax(Math.abs(half(cur))), el = clamp(want.el, EL_MIN, elMax);
        // 全周回る発射機は近い方へ、左右に限界がある発射機は限界をまたがない方へ回す
        const step = TURRET_SPEED * dt, turn = clamp(sam.az < 180 ? az - cur : half(az - cur), -step, step);
        ang.a = sam.az < 180 || (sam.continuous && Math.abs(cur) < 1440) ? cur + turn : half(cur + turn);
        if (typeof ang.U === "number") ang.U += turn;           // 回った量の合計（GeoFSの録画・再生用）
        ang.e = (ang.e || 0) + clamp(el - (ang.e || 0), -step, step);

        // 発射機カメラでは、発射機と一緒に視線も回す
        const cam = geofs.camera && geofs.camera.currentDefinition, look = cam && cam.turretLink && cam.orientations;
        if (look) { look.current[0] += turn; if (look.last) look.last[0] += turn; }

        const left = Math.hypot(half(az - ang.a), el - ang.e);
        aimText = outside && Math.abs(want.az) > sam.az + 1 ? "範囲外（車体を" + (side > 0 ? "右" : "左") + "へ）"
            : left >= 1 ? "自動 - 旋回中"
            : want.direct > elMax + 1 ? "範囲外（高すぎ）" : want.el < EL_MIN - 1 ? "範囲外（低すぎ）"
            : "自動 - 指向中";
        // 仰角の補正。発射機の上限に当たって足しきれない時は「上限」と出す
        if (LOFT.maxDeg > 0 && left < 1 && /指向中/.test(aimText)) {
            aimText = "指向中 補正+" + Math.max(0, Math.round(el - want.direct)) + "°" + (want.el > elMax + 0.5 ? "(上限)" : "");
        }
    }

    document.addEventListener("keydown", (e) => {
        if (!TURRET_KEY || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.key.toLowerCase() !== TURRET_KEY.toLowerCase()) return;
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
        if (!window.geofs || !geofs.aircraft || !samOf(geofs.aircraft.instance)) return;
        autoTurret = !autoTurret;
        if (!autoTurret) releaseTurret();
    });

    /* ------------------------------------------------------------------ *
     *  ミサイル（SAM Car / SAM Track）
     *  ・発射した人の画面で飛び方を計算し、発射の情報(位置・向き・目標)だけを st.t11.f で周りへ送る。
     *    同じアドオンを入れた人の画面では、それを受けて同じ計算で飛ばす
     *  ・撃てる相手は、このアドオンを入れている人だけ
     *  ・命中の影響は、命中された本人のアドオンが自分の機体に対してだけ起こす（HIT_EFFECT）。
     *    撃った側から相手の機体を操作することはない
     * ------------------------------------------------------------------ */
    const V3m = {
        add: (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k],
        sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
        dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
        cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
        len: (a) => Math.hypot(a[0], a[1], a[2]),
        unit: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
    };
    const cart = (v) => new Cesium.Cartesian3(v[0], v[1], v[2]);
    const ecef = (lat, lon, alt) => { const c = Cesium.Cartesian3.fromDegrees(lon, lat, alt); return [c.x, c.y, c.z]; };
    function enuAxes(lat, lon) {            // 東, 北, 上
        const sa = Math.sin(lat * rad), ca = Math.cos(lat * rad), so = Math.sin(lon * rad), co = Math.cos(lon * rad);
        return [[-so, co, 0], [-sa * co, -sa * so, ca], [ca * co, ca * so, sa]];
    }
    const fromEnu = (ax, v) => [0, 1, 2].map(k => ax[0][k] * v[0] + ax[1][k] * v[1] + ax[2][k] * v[2]);

    // モデルの向き: 弾頭 = +X, 上 = +Z（Cesiumの座標）
    function poseMatrix(pos, dir, up) {
        const side = V3m.unit(V3m.cross(up, dir)), top = V3m.cross(dir, side);
        return new Cesium.Matrix4(dir[0], side[0], top[0], pos[0], dir[1], side[1], top[1], pos[1], dir[2], side[2], top[2], pos[2], 0, 0, 0, 1);
    }

    const modelUrls = {};
    // kind: "sam" = SAM のミサイル, "agm" = AGM-114。それ以外はモデルのURL
    async function loadMissile(kind) {
        const data = { sam: MISSILE_GLB, agm: AGM_GLB }[kind];
        if (data && !modelUrls[kind]) {
            const bin = Uint8Array.from(atob(data), c => c.charCodeAt(0));
            modelUrls[kind] = URL.createObjectURL(new Blob([bin], { type: "model/gltf-binary" }));
        }
        const scene = geofs.api.viewer.scene;
        const opt = { url: modelUrls[kind] || kind, scene, show: false, incrementallyLoadTextures: false, environmentMapOptions: { enabled: false } };
        const model = Cesium.Model.fromGltfAsync ? await Cesium.Model.fromGltfAsync(opt) : Cesium.Model.fromGltf(opt);
        return scene.primitives.add(model);
    }
    function dropModel(model) { try { if (model) geofs.api.viewer.scene.primitives.remove(model); } catch (e) { /* 片付け済み */ } }

    /* ---- 煙と爆発 ---- */
    const puffs = [];
    let puffLayer = null;
    const puffImages = {};
    function puffImage(kind) {
        if (puffImages[kind]) return puffImages[kind];
        const c = document.createElement("canvas"), x = c.getContext("2d");
        c.width = c.height = 64;
        const r = x.createRadialGradient(32, 32, 2, 32, 32, 31);
        (kind === "fire" ? [[0, "rgba(255,255,235,1)"], [0.3, "rgba(255,205,90,.95)"], [0.65, "rgba(255,110,20,.55)"], [1, "rgba(120,30,0,0)"]]
            : kind === "soot" ? [[0, "rgba(22,20,18,.85)"], [0.5, "rgba(34,31,28,.5)"], [1, "rgba(50,46,42,0)"]]
            : [[0, "rgba(235,235,235,.75)"], [0.5, "rgba(215,215,215,.4)"], [1, "rgba(200,200,200,0)"]]).forEach(([o, col]) => r.addColorStop(o, col));
        x.fillStyle = r; x.fillRect(0, 0, 64, 64);
        return (puffImages[kind] = c);
    }
    function puff(kind, pos, from, to, life, alpha, drift) {       // drift = (任意) 流れる速さ(ECEF, m/s)
        const scene = geofs.api.viewer.scene;
        if (!puffLayer || (puffLayer.isDestroyed && puffLayer.isDestroyed())) { puffLayer = scene.primitives.add(new Cesium.BillboardCollection({ scene })); puffs.length = 0; }
        while (puffs.length > 900) puffLayer.remove(puffs.shift().b);
        const b = puffLayer.add({ position: cart(pos), sizeInMeters: true, width: from, height: from, color: new Cesium.Color(1, 1, 1, alpha) });
        b.setImage("t11-" + kind, puffImage(kind));       // 同じ名前なら画像は1枚だけ登録される
        puffs.push({ b, age: 0, from, to, life, alpha, pos, drift });
    }
    function updatePuffs(dt) {
        for (let i = puffs.length - 1; i >= 0; i--) {
            const p = puffs[i], k = (p.age += dt) / p.life;
            if (k >= 1) { puffLayer.remove(p.b); puffs.splice(i, 1); continue; }
            p.b.width = p.b.height = p.from + (p.to - p.from) * Math.sqrt(k);
            p.b.color = new Cesium.Color(1, 1, 1, p.alpha * (1 - k));
            if (p.drift) { p.pos = V3m.add(p.pos, p.drift, dt); p.b.position = cart(p.pos); }
        }
    }
    function explode(pos, k) {              // k = 大きさ
        puff("fire", pos, 10 * k, 90 * k, 1.3, 1);
        for (let i = 0; i < 9; i++) {
            const o = [0, 1, 2].map(() => (Math.random() - 0.5) * 36 * k);
            if (i < 4) puff("fire", V3m.add(pos, o, 0.6), 6 * k, 45 * k, 0.7 + Math.random() * 0.6, 0.9);
            puff("smoke", V3m.add(pos, o, 1), 12 * k, (60 + Math.random() * 40) * k, 6 + Math.random() * 3, 0.8);
        }
    }

    /* ---- 飛翔 ---- */
    const flights = [];
    // 目標の今の位置(ECEF)と速度(ECEF, m/s)
    function targetNow(m) {
        const t = m.target, me = m.atMe;
        let lla = null, vel = [0, 0, 0];
        if (me) {
            const ac = geofs.aircraft.instance;
            lla = ac.llaLocation;
            if (ac.rigidBody && numbers(ac.rigidBody.v_linearVelocity, 3)) vel = ac.rigidBody.v_linearVelocity;
        } else {
            const u = multiplayer.users && multiplayer.users[t.id], p = u && currentPosition(u);
            if (p) {
                const d = latestData(u), shown = u.model && u.currentInterpolatedCoord;     // 画面に描かれている位置を優先
                lla = shown && isFinite(shown[0]) && isFinite(shown[1]) ? shown : [p.lat, p.lon, p.alt];
                vel = [p.ve, p.vn, ((d.ve && d.ve[2]) || 0) * 1000];
            } else {
                lla = predicted(t);
                vel = [t.w[1] * 1e3 * 111200 * Math.cos(lla[0] * rad), t.w[0] * 1e3 * 111200, t.w[2] * 1e3];
            }
        }
        return { pos: ecef(lla[0], lla[1], lla[2]), vel: fromEnu(enuAxes(lla[0], lla[1]), vel) };
    }

    const missileSpeed = (t, kind) => kind === "agm" ? (t < 1.2 ? 80 + 330 * t : Math.max(250, 476 - (t - 1.2) * 12))
        : t < 3.5 ? 40 + 246 * t : Math.max(500, 900 - (t - 3.5) * 8);

    function stepMissile(m, dt) {
        const T = m.decoy ? decoyNow(m.decoy, dt) : targetNow(m), agm = m.kind === "agm", v = missileSpeed(m.t, m.kind);
        const dist = V3m.len(V3m.sub(T.pos, m.pos));
        const aim = V3m.unit(V3m.sub(V3m.add(T.pos, T.vel, Math.min(dist / Math.max(v, 300), 12)), m.pos));
        // 発射機と同じ補正で、遠いうちは目標より上を向いて弧を描く
        const up = V3m.unit(m.pos), el = Math.asin(clamp(V3m.dot(aim, up), -1, 1));
        const el2 = Math.max(el, Math.min(el + (agm ? 8 * clamp((dist - 1500) / 5000, 0, 1) : loftOf(dist)) * rad, 80 * rad));
        const flat = V3m.unit(V3m.add(aim, up, -Math.sin(el)));
        const want = el2 > el ? V3m.add(flat.map(x => x * Math.cos(el2)), up, Math.sin(el2)) : aim;
        if (m.t > 0.4) {
            const rate = ((agm ? 60 : 35) + 325 * clamp((3000 - dist) / 3000, 0, 1)) * rad * dt;
            const ang = Math.acos(clamp(V3m.dot(m.dir, want), -1, 1));
            if (ang <= rate) m.dir = V3m.unit(want);
            else {
                const s = V3m.unit(V3m.add(want, m.dir, -V3m.dot(m.dir, want)));
                m.dir = V3m.unit(V3m.add(m.dir.map(x => x * Math.cos(rate)), s, Math.sin(rate)));
            }
        }
        const from = m.pos;
        m.pos = V3m.add(from, m.dir, v * dt);
        m.t += dt;

        // この1歩の間に目標へ一番近づいた距離
        const rel = V3m.sub(T.pos, from), along = clamp(V3m.dot(rel, m.dir), 0, v * dt);
        const near = V3m.len(V3m.sub(rel, m.dir.map(x => x * along)));
        m.dist = near;
        if (near < 25 || (m.best < 60 && near > m.best)) return finishMissile(m, !m.decoy, T.pos);
        m.best = Math.min(m.best, near);
        if (m.t > (agm ? AGM : MISSILE).maxSec) return finishMissile(m, false, m.pos);

        for (let gap = V3m.len(V3m.sub(m.pos, m.puffAt)); gap >= 22; gap -= 22) {
            m.puffAt = V3m.add(m.puffAt, V3m.unit(V3m.sub(m.pos, m.puffAt)), 22);
            puff("smoke", V3m.add(m.puffAt, m.dir, -2), agm ? 1.2 : 3, agm ? 6 : 14, agm ? 3 : 5, agm ? 0.45 : 0.7);
        }
    }

    function finishMissile(m, hit, pos) {
        m.done = true;
        explode(pos, m.kind === "agm" ? 0.45 : 1);
        dropModel(m.model); m.model = null;
        if (m.mark) m.mark.remove();
        if (m.own) { endedShots.push({ key: m.key, hit, target: m.target }); if (endedShots.length > 12) endedShots.shift(); }
        if (m.own) shotText = { text: m.decoy ? "フレアで回避されました - " + m.target.name : hit ? "命中 - " + m.target.name + (takesHit(m.target.id) ? m.kind === "agm" ? "（炎上・行動不能）" : "（エンジン停止・操縦不能）" : "（相手は影響を受けない設定か古い版）") : "外れました", until: performance.now() + 6000, hit };
        else if (hit && m.atMe) takeHit(m.from, m.kind);
    }

    function startFlight(pos, dir, target, model, own, kind) {
        // atMe: 自分が狙われている（飛んでくる間に自分のIDが変わっても追えるよう、最初に決める）
        const m = { pos, dir, target, model, own, kind, atMe: !own && !!target.id && target.id === String(multiplayer.myId || ""), t: 0, best: Infinity, dist: Infinity, puffAt: pos, done: false };
        if (own) {
            m.mark = el("div", { style: "position:fixed;z-index:60;pointer-events:none;display:none;transform:translate(-50%,-50%);color:#ff6b5a;font:600 12px sans-serif;text-shadow:0 0 3px #000,0 0 3px #000;white-space:nowrap;" });
            document.body.appendChild(m.mark);
        }
        flights.push(m);
        for (let i = 0; i < 5; i++) puff("smoke", V3m.add(pos, dir, -1.5 - i * 0.7), 1.5, 6 + i, 2.5, 0.8);
        if (!model) loadMissile(kind).then(x => { if (m.done) dropModel(x); else m.model = x; }).catch(e => log("ミサイルのモデルを読めません", e));
        startMissileLoop();
        return m;
    }

    // 他の人が撃ったミサイル。届いたデータなので、形と範囲を確かめてから使う
    const seenShots = new Set();
    function receiveShots(id, data, list, kind) {
        if (!Array.isArray(list) || !window.geofs || !geofs.aircraft || !geofs.aircraft.instance) return;
        for (const f of list.slice(0, 4)) {
            const key = id + ":" + (f && f.n);
            if (!f || !isFinite(f.n) || seenShots.has(key)) continue;
            if (!numbers(f.o, 3) || !numbers(f.d, 2) || !numbers(f.p, 3) || !numbers(f.w, 3) || !isFinite(f.m)) continue;
            if (Math.abs(f.o[0] - data.co[0]) > 0.02 || Math.abs(f.o[1] - data.co[1]) > 0.03 || Math.abs(f.o[2] - data.co[2]) > 200) continue;
            if (Math.abs(multiplayer.getServerTime() - f.m) > 12000 || flights.length >= 12) continue;
            if (String(f.i) !== String(multiplayer.myId || "") && !isMember(f.i)) continue;     // 狙えるのは導入者だけ
            if (kind === "agm" && String(f.i) === String(multiplayer.myId || "") && !isGroundVehicle(geofs.aircraft.instance)) continue;     // 対地ミサイルは地上車両だけ
            if (relative(geofs.aircraft.instance.llaLocation, f.o[0], f.o[1]).km > 100) continue;
            seenShots.add(key);
            if (seenShots.size > 300) seenShots.delete(seenShots.values().next().value);
            const b = f.d[0] * rad, e = f.d[1] * rad;
            const dir = fromEnu(enuAxes(f.o[0], f.o[1]), [Math.cos(e) * Math.sin(b), Math.cos(e) * Math.cos(b), Math.sin(e)]);
            const shot = startFlight(ecef(f.o[0], f.o[1], f.o[2]), dir, { id: String(f.i).slice(0, 24), name: "", p: f.p, w: f.w, time: f.m }, null, false, kind);
            shot.from = String(data.cs || "").trim().slice(0, 24) || "(名前なし)"; shot.key = String(f.n);
        }
    }

    /* ------------------------------------------------------------------ *
     *  フレア（GeoFS Independent Flare Addon の画像・音・間隔をそのまま使う）
     *    ・キーを押している間、FLARE.everyMs ごとに1発出る
     *    ・ミサイルがそれるかどうかは、狙われた本人のアドオンだけが決め、結果を周りへ知らせる（t11.j）
     *    ・元のフレア用アドオンも動いている時は、絵と音はそちらに任せる
     * ------------------------------------------------------------------ */
    let flaring = false, flareAt = -1e9, flareSound = null, evadedUntil = 0, lastFlare = null;
    const flareUsers = new Map();       // フレアを出しているほかの人 -> 最後に届いた時刻
    const evaded = [];                  // 自分がかわしたミサイル { key, until }
    const endedShots = [];              // 自分が撃って飛び終えたミサイル（後から「回避された」と届くことがある）
    const otherFlareAddon = () => !!window.__independentFlareAddon__;

    function drawFlare(lla) {
        const list = geofs.api.viewer.entities;
        const e = list.add({
            position: Cesium.Cartesian3.fromDegrees(lla[1], lla[0], lla[2]),
            billboard: { image: FLARE.image, sizeInMeters: true, width: FLARE.size, height: FLARE.size, verticalOrigin: Cesium.VerticalOrigin.CENTER }
        });
        setTimeout(() => { try { list.remove(e); } catch (x) { /* 画面が作り直された */ } }, FLARE.lifeMs);
    }

    function setFlaring(on) {
        if (flaring === on) return;
        flaring = on;
        try {
            if (on && !otherFlareAddon() && FLARE.volume > 0 && !(geofs.preferences && geofs.preferences.sound === false)) {
                if (!flareSound) { flareSound = new Audio(FLARE.sound); flareSound.loop = true; }
                flareSound.volume = clamp(FLARE.volume, 0, 1);
                flareSound.currentTime = 0;
                flareSound.play().catch(() => { });
            } else if (flareSound) flareSound.pause();
        } catch (e) { /* 音が出せない環境 */ }
    }

    // ミサイル m をフレアへ向かわせる
    function lure(m) {
        const T = targetNow(m);
        m.decoy = { pos: T.pos, vel: T.vel };
        m.best = Infinity;
    }

    // フレアは急に減速しながら落ちていく
    function decoyNow(d, dt) {
        const slow = Math.exp(-dt / 0.8);
        d.vel = V3m.add(d.vel.map(x => x * slow), V3m.unit(d.pos), -9.8 * dt);
        d.pos = V3m.add(d.pos, d.vel, dt);
        return d;
    }

    // ミサイルから見て、フレアが自機の手前(front)・左右(side)・向こう側(back)のどこにあるか
    //   flare / missile: 自機から見たフレアとミサイルの位置
    function flareSide(flare, missile) {
        if (V3m.len(flare) < 5) return "side";              // ほぼ止まっていて、フレアが自機に重なっている
        const c = V3m.dot(V3m.unit(flare), V3m.unit(missile));
        return c > Math.SQRT1_2 ? "front" : c < -Math.SQRT1_2 ? "back" : "side";       // 境目は45度と135度
    }

    // フレア1発ごとに、近づいているミサイルがそれるかを決める。flare = フレアの位置
    function tryEvade(flare) {
        const ac = geofs.aircraft.instance, roll = Math.abs(half((ac.htr && ac.htr[2]) || 0));
        const bonus = roll >= FLARE.turnDeg ? FLARE.turnBonus : 1;
        for (const m of flights) {
            if (!m.atMe || m.done || m.decoy || (m.kind === "agm" && !AGM.flare)) continue;
            const own = targetNow(m).pos, toMissile = V3m.sub(m.pos, own), dist = V3m.len(toMissile);
            if (dist > FLARE.maxKm * 1000 || dist < 200) continue;
            if (Math.random() >= FLARE.chance[flareSide(V3m.sub(flare, own), toMissile)] * bonus) continue;
            lure(m);
            evaded.push({ key: m.key, until: Date.now() + 15000 });
            evadedUntil = performance.now() + 3000;
        }
    }

    setInterval(() => {
        try {
            if (!window.geofs || geofs.pause || !geofs.aircraft || !geofs.aircraft.instance || !geofs.aircraft.instance.llaLocation) return;
            const own = geofs.aircraft.instance.llaLocation;
            if (lastFlare) { tryEvade(lastFlare); lastFlare = null; }       // 1つ前に出したフレア（もう自機から離れている）で判定する
            if (flaring) {
                flareAt = Date.now();
                if (!otherFlareAddon()) drawFlare(own);
                lastFlare = ecef(own[0], own[1], own[2]);
            }
            for (const [id, at] of flareUsers) {
                const u = multiplayer.users[id], p = u && currentPosition(u);
                if (!p || Date.now() - at > 1500) { flareUsers.delete(id); continue; }
                if (relative(own, p.lat, p.lon).km > 60) continue;
                const c = u.model && u.currentInterpolatedCoord;
                drawFlare(c && isFinite(c[0]) && isFinite(c[1]) ? c : [p.lat, p.lon, p.alt]);
            }
        } catch (e) { if (!flareFailed) { flareFailed = true; console.error("[Type11 Live Radar] フレア", e); } }
    }, FLARE.everyMs);
    let flareFailed = false;

    // 送信データに足す情報。l: フレアを出している, j: かわしたミサイル
    function withFlare(t) {
        while (evaded.length && evaded[0].until < Date.now()) evaded.shift();
        const l = Date.now() - flareAt < 1000;
        return l || evaded.length ? Object.assign({}, t, l ? { l: 1 } : {}, evaded.length ? { j: evaded.slice(-6).map(x => x.key) } : {}) : t;
    }

    // 送る直前に、自分の状態を足す
    function withState(t) {
        const s = Object.assign({}, withFlare(t)), ac = geofs.aircraft && geofs.aircraft.instance;
        if (isGroundVehicle(ac)) s.g = 1;
        if (damage && damage.burn) s.b = 1;
        return s;
    }

    // ほかの人から届いた、フレアと回避の情報
    function receiveFlare(id, m) {
        if (m.l === 1) flareUsers.set(id, Date.now()); else flareUsers.delete(id);
        if (!Array.isArray(m.j)) return;
        const fromTarget = (t) => t.id === id || !(multiplayer.users && multiplayer.users[t.id]);      // 狙われた本人からの知らせだけを使う
        for (const key of m.j.slice(0, 6)) {
            if (typeof key !== "string") continue;
            for (const f of flights) if (f.key === key && !f.atMe && !f.done && !f.decoy && fromTarget(f.target)) lure(f);
            const e = endedShots.find(x => x.key === key && x.hit && fromTarget(x.target));
            if (e) { e.hit = false; shotText = { text: "フレアで回避されました - " + e.target.name, until: performance.now() + 6000, hit: false }; }
        }
    }

    const isFlareKey = (e) => !!FLARE.key && (e.key.toLowerCase() === FLARE.key.toLowerCase() || e.code === "Key" + FLARE.key.toUpperCase());
    window.addEventListener("keydown", (e) => {
        if (!e.key || e.repeat || e.ctrlKey || e.altKey || e.metaKey || !isFlareKey(e)) return;
        if (e.target && (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable)) return;
        if (window.geofs && geofs.aircraft && geofs.aircraft.instance) setFlaring(true);
    }, true);
    window.addEventListener("keyup", (e) => { if (e.key && isFlareKey(e)) setFlaring(false); }, true);
    window.addEventListener("blur", () => setFlaring(false), true);

    /* ---- 命中された側: 自分の機体のエンジンと操縦を止める ---- */
    let damage = null, graceUntil = 0, damageHooked = false, damageBox = null;

    function hookDamage() {
        if (damageHooked || !window.controls || !controls.update || !controls.reset) return;
        damageHooked = true;
        const update = controls.update, reset = controls.reset;
        controls.update = function () {
            const r = update.apply(this, arguments);
            if (damage) try { applyDamage(); } catch (e) { log("被弾の処理エラー", e); }
            return r;
        };
        // フライトのやり直しや場所の移動では、GeoFSが必ずこれを呼ぶ
        controls.reset = function () { repair(); return reset.apply(this, arguments); };
    }

    function takeHit(from, kind) {
        const burn = kind === "agm";
        if (burn && !isGroundVehicle(geofs.aircraft.instance)) return;
        if (!HIT_EFFECT) { notify(from + " のミサイルが命中しました（影響を受けない設定です）"); return; }
        if ((damage && (damage.burn || !burn)) || performance.now() < graceUntil) { notify(from + " のミサイルが命中しました（影響なし）"); return; }
        hookDamage();
        if (!damageHooked) { notify(from + " のミサイルが命中しました（このGeoFSでは操縦を止められませんでした）"); return; }
        damage = { def: geofs.aircraft.instance.definition, burn };
        if (burn) startMissileLoop();
        if (!damageBox) {
            damageBox = el("div", { style: "position:fixed;z-index:61;left:50%;top:110px;transform:translateX(-50%);pointer-events:none;padding:10px 18px;border:2px solid #ff5a4a;border-radius:6px;background:rgba(40,8,6,.88);color:#ffd6d0;font:600 16px sans-serif;text-align:center;line-height:1.6;" });
            document.body.appendChild(damageBox);
        }
        damageBox.replaceChildren(el("div", { textContent: burn ? "被弾 - 炎上・行動不能" : "被弾 - エンジン停止・操縦不能" }), el("div", { style: "font-size:13px;", textContent: from + " のミサイルが命中しました。R キーでやり直すと直ります" }));
        damageBox.style.display = "";
        applyDamage();
    }

    // 毎フレーム、GeoFSが入力を読んだ直後に呼ばれる
    function applyDamage() {
        const ac = geofs.aircraft.instance;
        if (ac.definition !== damage.def) { repair(); return; }         // 機体を乗り換えた
        if (window.flight && flight.recorder && flight.recorder.playing) return;
        if (geofs.autopilot && geofs.autopilot.on) geofs.autopilot.turnOff();
        if (ac.engine && ac.engine.on) {
            const stop = ac.stopEngines || ac.stopEngine;
            if (stop) stop.call(ac); else ac.engine.on = false;
        }
        ["master", "masterLeft", "masterRight", "pitch", "rawPitch", "roll", "yaw", "steering"].forEach(k => { if (k in controls) controls[k] = 0; });
        for (const k in controls) if (/^(throttle|reverse)(Left|Right|\d+)?$/.test(k) && typeof controls[k] === "number") controls[k] = 0;
        if (!damage.burn) return;
        // 炎上: その場で止め、発射機も今の角度で固定する
        if ("brakes" in controls) controls.brakes = 1;
        const rb = ac.rigidBody, v = rb && rb.v_linearVelocity;
        if (rb && rb.setLinearVelocity && numbers(v, 3) && (ac.groundContact || geofs.animation.values.groundContact)) {
            const k = Math.hypot(v[0], v[1]) < 0.3 ? 0 : 0.9;
            rb.setLinearVelocity([v[0] * k, v[1] * k, v[2]]);
        }
        const acc = controls.accessories;
        if (samOf(ac) && acc) { if (damage.acc === undefined) damage.acc = acc.target; acc.target = 1; }
    }

    function repair() {
        if (!damage) return;
        if (damage.burn) {
            if ("brakes" in controls) controls.brakes = 0;
            if (damage.acc !== undefined && controls.accessories && geofs.aircraft.instance.definition === damage.def) controls.accessories.target = damage.acc;
        }
        damage = null;
        graceUntil = performance.now() + HIT_GRACE_SEC * 1000;
        if (damageBox) damageBox.style.display = "none";
        ["master", "masterLeft", "masterRight"].forEach(k => { if (k in controls) controls[k] = 1; });
        // やり直しの処理が終わってから、エンジンが止まったままなら始動する
        setTimeout(() => {
            const ac = geofs.aircraft.instance, start = ac.startEngines || ac.startEngine;
            if (!damage && ac.engine && !ac.engine.on && start) start.call(ac);
        }, 1500);
    }

    /* ------------------------------------------------------------------ *
     *  対地ミサイル(AGM-114)を積む機体（STRIKE_LIST）
     *    ・1回目の STRIKE_KEY で地上車両をロックし、もう一度押すと1発撃つ。Shift を押しながらで解除
     *    ・ロックできるのは、このアドオン(2.12以降)を入れている人の地上車両だけ。
     *      地上車両かどうかは相手のアドオンが自分で判定し、t11.g で知らせてくる
     * ------------------------------------------------------------------ */
    let strike = null;          // { def, conf, loaded:[...], lock, cand, lastShot, reloadAt }
    const carriers = new Map(); // ほかの人の搭載機のユーザーID -> { at, mask: 残っているミサイル, conf }

    function strikeOf(ac) {
        const rec = ac && ac.aircraftRecord;
        return (rec && STRIKE_LIST.find(x => x.id === String(rec.id))) || null;
    }

    // 地上車両か: 車輪があって翼が無い
    let groundCache = { def: null, value: false };
    function isGroundVehicle(ac) {
        const def = ac && ac.definition, id = String((ac && ac.aircraftRecord && ac.aircraftRecord.id) || "");
        if (!def) return false;
        if (groundCache.def !== def || groundCache.id !== id) {
            const parts = Object.values(ac.parts || {});
            groundCache = { def, id, value: GROUND_IDS.includes(id) || !!samOf(ac) || (parts.some(p => p.type === "wheel") && !parts.some(p => p.type === "airfoil")) };
        }
        return groundCache.value;
    }

    // その人の車両の今の位置。遠すぎる・情報が古い・もう燃えている相手は null
    function groundTarget(id, own) {
        const info = members.get(id), u = multiplayer.users && multiplayer.users[id];
        if (!info || !info.ground || info.burn || !isMember(id) || !u) return null;
        const d = latestData(u), p = currentPosition(u);
        if (!p || multiplayer.getServerTime() - d.ti > 15000) return null;
        const km = relative(own, p.lat, p.lon).km;
        if (km > AGM.maxKm) return null;
        return {
            id, name: userName(u).slice(0, 24), aircraft: aircraftName(u).slice(0, 40), km, p: [p.lat, p.lon, p.alt],
            w: numbers((d.ve || []).slice(0, 3), 3) ? d.ve.slice(0, 3) : [0, 0, 0], kt: p.kt, time: multiplayer.getServerTime()
        };
    }

    // 画面の中央からの近さ(0 = 中央)。画面に入っていなければ null
    function fromCenter(t) {
        const C = Cesium, scene = geofs.api.viewer.scene, cam = scene.camera, pos = C.Cartesian3.fromDegrees(t.p[1], t.p[0], t.p[2]);
        if (C.Cartesian3.dot(C.Cartesian3.subtract(pos, cam.positionWC, new C.Cartesian3()), cam.directionWC) <= 0) return null;
        const q = (C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates)(scene, pos);
        const w = scene.canvas.clientWidth, h = scene.canvas.clientHeight;
        return q && q.x >= 0 && q.y >= 0 && q.x <= w && q.y <= h ? Math.hypot(q.x - w / 2, q.y - h / 2) : null;
    }

    function findCandidate(own) {
        let best = null, near = Infinity, seen = false, old = false;
        for (const [id, info] of members) {
            const t = groundTarget(id, own);
            if (t) {
                seen = true;
                const c = fromCenter(t);
                if (c !== null && c < near) { near = c; best = t; }
            } else if (!info.ground && isMember(id)) {          // 印の無い古い版の車両
                const u = multiplayer.users && multiplayer.users[id], d = u && latestData(u), p = d && currentPosition(u);
                if (p && ["9121", "9122", "9125"].includes(String(d.ac)) && relative(own, p.lat, p.lon).km <= AGM.maxKm) old = true;
            }
        }
        return { best, why: seen ? "地上車両を画面に入れてください" : old ? "相手のアドオンが古いためロックできません（2.12以降が必要）" : AGM.maxKm + "km以内に、ロックできる地上車両がいません" };
    }

    const say = (text) => { shotText = { text, until: performance.now() + 3000 }; };
    const releaseLock = () => { if (strike) strike.lock = null; };

    function strikeKey(release) {
        const ac = geofs.aircraft.instance, own = ac.llaLocation, now = performance.now();
        if (!strike) return;
        if (damage) { say("被弾しているため使えません"); return; }
        if (release) { if (strike.lock) { releaseLock(); say("ロックを解除しました"); } return; }
        if (!strike.lock) {
            const f = findCandidate(own);
            if (!f.best) { say(f.why); return; }
            strike.lock = f.best; shotText = null;
            updateStrike(ac);           // 相手への警報を次の送信に間に合わせる
            return;
        }
        if (!strike.loaded.some(Boolean)) { say("再装填中"); return; }
        if (now - strike.lastShot < 700) return;
        fireAgm(ac, now);
    }

    // 機体のモデルの行列（右・前・上の向きと原点）
    function frameOf(model) {
        const m = model && model.modelMatrix;
        if (!m || !isFinite(m[12]) || !m[12]) return null;
        return { right: V3m.unit([m[0], m[1], m[2]]), fwd: V3m.unit([m[4], m[5], m[6]]), up: V3m.unit([m[8], m[9], m[10]]), pos: [m[12], m[13], m[14]] };
    }
    const onFrame = (f, v) => V3m.add(V3m.add(V3m.add(f.pos, f.right, v[0]), f.fwd, v[1]), f.up, v[2]);

    function fireAgm(ac, now) {
        const t = groundTarget(strike.lock.id, ac.llaLocation), f = frameOf(candidateModels(ac)[0]);
        if (!t || !f) { releaseLock(); say("ロックが外れました"); return; }
        const i = strike.loaded.indexOf(true), pos = onFrame(f, strike.conf.mounts[i].pos);
        strike.loaded[i] = false; strike.lastShot = now;
        if (!strike.loaded.some(Boolean)) strike.reloadAt = now + AGM.reloadSec * 1000;
        const shot = startFlight(pos, f.fwd, t, null, true, "agm");

        const c = Cesium.Cartographic.fromCartesian(cart(pos)), lat = c.latitude / rad, lon = c.longitude / rad, d = enuAxes(lat, lon).map(k => V3m.dot(k, f.fwd));
        recentShots.push({ until: Date.now() + 5000, f: {
            n: +(shot.key = String(++shotNo)), i: t.id, m: Math.round(multiplayer.getServerTime()), o: [+lat.toFixed(7), +lon.toFixed(7), +c.height.toFixed(1)],
            d: [+(Math.atan2(d[0], d[1]) / rad).toFixed(1), +(Math.asin(clamp(d[2], -1, 1)) / rad).toFixed(1)],
            p: [+t.p[0].toFixed(6), +t.p[1].toFixed(6), Math.round(t.p[2])], w: t.w
        } });
    }

    /* ---- パイロンとミサイルの表示 ----
     *  自分の機体   : GeoFS の addParts で機体の部品として付ける（機体に固定され、機体と一緒に消える）
     *  ほかの人の機体: 部品を付けられないので、描かれる瞬間にその機体と同じ位置・向きに合わせる
     *  どちらも、撃ったミサイルのノードだけを隠す */
    const POD_PART = "t11_pods";
    const setNode = (model, name, show) => { const n = model.getNode(name); if (n && n.show !== show) n.show = show; };
    const maskOf = (loaded) => loaded.reduce((s, x, i) => s | (x ? 1 << i : 0), 0);
    function showLoaded(model, conf, mask) {
        try { conf.mounts.forEach((m, i) => setNode(model, m.node, !!(mask >> i & 1))); } catch (e) { /* 読み込み中 */ }
    }

    function updateOwnPods(ac) {
        if (!ac.parts || !ac.addParts) return;
        if (!ac.parts[POD_PART]) ac.addParts([{ name: POD_PART, model: strike.conf.model, position: [0, 0, 0], rotation: [0, 0, 0] }]);
        const o = ac.parts[POD_PART] && ac.parts[POD_PART].object3d, w = o && o.model;
        if (w && w._model) showLoaded(w._model, strike.conf, maskOf(strike.loaded));
    }

    const pods = new Map();     // ほかの人のユーザーID -> { conf, body: その機体のモデル, model, at }
    function dropPod(id) {
        const p = pods.get(id);
        pods.delete(id);
        if (p) { p.gone = true; dropModel(p.model); }
    }
    function wantPod(id, conf, body, mask) {
        let p = pods.get(id);
        if (p && p.conf !== conf) { dropPod(id); p = null; }
        if (!p) {
            p = { conf, model: null };
            pods.set(id, p);
            const mine = p;
            loadMissile(conf.model).then(x => {
                if (mine.gone) { dropModel(x); return; }
                const update = x.update;
                x.update = function () {        // 描画の直前
                    const b = mine.body;
                    if (b && !(b.isDestroyed && b.isDestroyed())) { Cesium.Matrix4.clone(b.modelMatrix, this.modelMatrix); this.show = b.show !== false; }
                    return update.apply(this, arguments);
                };
                x.show = true;
                mine.model = x;
            }).catch(e => log("パイロンのモデルを読めません", e));
        }
        p.body = body; p.at = performance.now();
        if (p.model) showLoaded(p.model, conf, mask);
    }

    // 約0.1秒ごとに呼ばれる。何を表示するかを決める
    function updatePods() {
        const ac = geofs.aircraft.instance, own = ac.llaLocation, list = [];
        if (strike) updateOwnPods(ac);
        for (const [id, x] of carriers) {
            const u = multiplayer.users && multiplayer.users[id], p = u && currentPosition(u), m = u && u.model && (u.model._model || u.model);
            if (!p || Date.now() - x.at > MEMBER_LIFE_MS) { carriers.delete(id); continue; }
            const km = relative(own, p.lat, p.lon).km;
            if (km < 5 && frameOf(m)) list.push({ id, x, m, km });
        }
        list.sort((a, b) => a.km - b.km).slice(0, 4).forEach(q => wantPod(q.id, q.x.conf, q.m, q.x.mask));
        for (const [id, p] of pods) if (performance.now() - p.at > 600) dropPod(id);
    }

    /* ---- 炎上している車両の炎と黒い煙 ---- */
    let fireAcc = 0;
    function updateFires(dt) {
        fireAcc += dt;
        if (fireAcc < 0.08) return;
        const n = Math.min(3, Math.floor(fireAcc / 0.08));
        fireAcc = 0;
        const own = geofs.aircraft.instance.llaLocation, at = [];
        if (damage && damage.burn) at.push(own);
        for (const [id, x] of members) {
            if (!x.burn || !isMember(id)) continue;
            const u = multiplayer.users && multiplayer.users[id], p = u && currentPosition(u);
            if (!p) continue;
            const c = u.model && u.currentInterpolatedCoord, lla = c && isFinite(c[0]) && isFinite(c[1]) ? c : [p.lat, p.lon, p.alt];
            if (relative(own, lla[0], lla[1]).km < 25) at.push(lla);
        }
        for (const lla of at.slice(0, 6)) {
            const base = ecef(lla[0], lla[1], lla[2]), ax = enuAxes(lla[0], lla[1]), r = () => Math.random() - 0.5;
            for (let i = 0; i < n; i++) {
                puff("fire", V3m.add(base, fromEnu(ax, [r() * 2.2, r() * 2.6, 0.8 + Math.random()]), 1), 1.6, 3.6, 0.7 + Math.random() * 0.4, 0.95, fromEnu(ax, [0.3, 0.2, 3]));
                if (Math.random() < 0.45) puff("soot", V3m.add(base, fromEnu(ax, [r() * 1.6, r() * 1.6, 2.6]), 1), 2, 13, 6 + Math.random() * 2, 0.75, fromEnu(ax, [1.4, 0.7, 4.5]));
            }
        }
    }

    // 約0.1秒ごとに呼ばれる
    function updateStrike(ac) {
        const conf = ac && strikeOf(ac);
        if (!conf) {
            if (strike) { strike = null; if (hud) hud.armRelease.style.display = "none"; }
            return;
        }
        const now = performance.now(), own = ac.llaLocation;
        if (!strike || strike.def !== ac.definition) strike = { def: ac.definition, conf, loaded: conf.mounts.map(() => true), lock: null, cand: null, lastShot: -1e9, reloadAt: 0 };
        if (!hud) buildHud();
        startMissileLoop();
        if (!strike.loaded.some(Boolean) && now >= strike.reloadAt) strike.loaded = strike.loaded.map(() => true);
        if (strike.lock) {
            const t = damage ? null : groundTarget(strike.lock.id, own), info = members.get(strike.lock.id);
            if (!t) say(damage ? "被弾しました" : info && info.burn ? "目標は炎上しています" : "ロックが外れました");
            strike.lock = t;
        }
        strike.cand = strike.lock || damage ? null : findCandidate(own).best;
        const t = hudTarget = strike.lock;
        outgoing = Object.assign({ v: 1, x: 1, e: +HIT_EFFECT, k: "a", a: t ? t.id : "", q: maskOf(strike.loaded) }, shotsToSend());

        hud.box.style.display = "";
        hud.title.textContent = conf.label + (t ? " ロック中" : " ロックなし");
        hud.title.style.color = t ? COL.foe : COL.orange;
        hud.name.style.display = t ? "" : "none";
        hud.rows.forEach((x, i) => { x.d.style.display = t && i < 5 ? "flex" : "none"; });
        hud.armRelease.style.display = t ? "" : "none";
        if (t) fillTarget(ac, t);
        else if (strike.cand) hud.markText.textContent = (STRIKE_KEY ? "[" + STRIKE_KEY.toUpperCase() + "] でロック  " : "") + strike.cand.name + "  " + strike.cand.km.toFixed(1) + "km";
    }

    function updateStrikeHud(now) {
        const left = strike.loaded.filter(Boolean).length, fly = flights.filter(m => m.own && !m.done);
        let msg, color = COL.text;
        if (shotText && now < shotText.until) { msg = shotText.text; color = shotText.hit ? COL.green : COL.orange; }
        else if (fly.length) msg = "飛翔中 " + fly.length + "発 / 目標まで " + (Math.min(...fly.map(m => m.dist)) / 1000).toFixed(1) + "km";
        else if (!left) msg = "再装填中 " + Math.max(1, Math.ceil((strike.reloadAt - now) / 1000)) + "秒";
        else msg = strike.lock ? "発射できます" : strike.cand ? "ロックできます" : "地上車両を画面に入れてください";
        hud.arm.style.display = "";
        hud.armCount.textContent = "残り " + left + " / " + strike.loaded.length + "発";
        hud.armText.textContent = msg; hud.armText.style.color = color;
        hud.armButton.style.opacity = (strike.lock ? left : strike.cand) ? "1" : "0.5";
        hud.armButton.textContent = (strike.lock ? "発射" : "ロック") + keyText(STRIKE_KEY);
    }

    /* ---- 発射機側 ---- */
    let arms = null;            // { ang, loaded:[...], models:[...], wait, lastShot, reloadAt }
    let shotText = null, shotNo = Math.floor(Date.now() / 100) % 1e8;
    const recentShots = [];     // 周りへ知らせる発射 { f, until }

    // 発射管 i の中のミサイルの位置と向き(ECEF)
    function tubePose(ac, conf, ang, i) {
        const e = (ang.e || 0) * rad, a = (ang.a || 0) * rad;
        const turn = (v) => {       // 仰角 -> 砲塔の旋回
            const y = v[1] * Math.cos(e) - v[2] * Math.sin(e), z = v[1] * Math.sin(e) + v[2] * Math.cos(e);
            return [v[0], y, z];
        };
        const yaw = (v) => [v[0] * Math.cos(a) + v[1] * Math.sin(a), -v[0] * Math.sin(a) + v[1] * Math.cos(a), v[2]];
        const F = ac.object3d.getWorldFrame(), lla = ac.llaLocation, ax = enuAxes(lla[0], lla[1]);
        const world = (v) => fromEnu(ax, [0, 1, 2].map(k => F[0][k] * v[0] + F[1][k] * v[1] + F[2][k] * v[2]));
        const t = (conf.tilt || 0) * rad;
        const g = turn([conf.tubes[i], conf.center[0], conf.center[1]]);
        const body = V3m.add(yaw(V3m.add(g, conf.gun, 1)), conf.turret, 1);
        return { pos: V3m.add(ecef(lla[0], lla[1], lla[2]), world(body), 1), dir: world(yaw(turn([0, Math.cos(t), Math.sin(t)]))), up: world(yaw(turn([0, -Math.sin(t), Math.cos(t)]))) };
    }

    const missileCar = () => {
        const ac = window.geofs && geofs.aircraft && geofs.aircraft.instance, sam = samOf(ac), ang = sam && sam.missile && ac.definition && ac.definition[sam.state];
        return ang ? { ac, sam, conf: sam.missile, ang } : null;
    };

    function openLids(conf) {
        const g = window.controls && controls[conf.lidControl];
        if (!g || g.target === 1) return;
        const set = controls.setters && controls.setters[{ gear: "setGear", airbrakes: "setAirbrakesUp" }[conf.lidControl]];
        if (set) set.set();
        if (conf.lidControl === "airbrakes" && g.target !== 1) {       // setAirbrakesUp が無い版
            g.target = 1; g.armed = 0;
            if (controls.setPartAnimationDelta) controls.setPartAnimationDelta(g);
        } else if (!set) g.target = 1;
    }

    // 今撃てるか。wait: 待てば撃てる / no: 撃てない / null: 撃てる
    function fireBlock(car, now) {
        if (damage && damage.burn) return { no: "炎上しているため撃てません" };
        if (!arms.loaded.some(Boolean)) return { no: "再装填中 " + Math.max(1, Math.ceil((arms.reloadAt - now) / 1000)) + "秒" };
        if (!hudTarget) return { no: "目標なし" };
        if (!isMember(hudTarget.id)) return { no: "相手がアドオン未導入のため撃てません" };
        const p = predicted(hudTarget), km = relative(car.ac.llaLocation, p[0], p[1]).km;
        if (km > MISSILE.maxKm) return { no: "射程外（" + MISSILE.maxKm + "kmまで）" };
        const want = aimAngles(car.ac, car.sam, p), elMax = car.sam.elMax(Math.abs(half(car.ang.a || 0)));
        const off = Math.hypot(half(want.az - (car.ang.a || 0)), clamp(want.el, EL_MIN, elMax) - (car.ang.e || 0));
        if (off > (autoTurret ? 3 : 45)) return autoTurret ? { wait: "発射機を旋回中" } : { no: "発射機が目標を向いていません" };
        if ((geofs.animation.values[car.conf.lid] || 0) < car.conf.lidOpen) return { wait: "蓋を開放中", lid: true };
        if (now - arms.lastShot < 700) return { wait: "次弾準備" };
        return null;
    }

    function requestFire() {
        const car = missileCar(), now = performance.now();
        if (!car || !arms) return;
        const b = fireBlock(car, now);
        if (b && b.no) { shotText = { text: b.no, until: now + 3000 }; return; }
        arms.wait = now + 15000;
    }

    function fire(car, now) {
        const i = arms.loaded.indexOf(true), pose = tubePose(car.ac, car.conf, car.ang, i), t = hudTarget;
        arms.loaded[i] = false; arms.lastShot = now; arms.wait = 0;
        if (!arms.loaded.some(Boolean)) arms.reloadAt = now + MISSILE.reloadSec * 1000;
        const model = arms.models[i]; arms.models[i] = null;
        const shot = startFlight(pose.pos, pose.dir, Object.assign({}, t), model && typeof model !== "string" ? model : null, true, "sam");

        const c = Cesium.Cartographic.fromCartesian(cart(pose.pos)), lat = c.latitude / rad, lon = c.longitude / rad, ax = enuAxes(lat, lon);
        const d = ax.map(k => V3m.dot(k, pose.dir)), p = predicted(t);
        recentShots.push({ until: Date.now() + 5000, f: {
            n: +(shot.key = String(++shotNo)), i: t.id, m: Math.round(multiplayer.getServerTime()), o: [+lat.toFixed(7), +lon.toFixed(7), +c.height.toFixed(1)],
            d: [+(Math.atan2(d[0], d[1]) / rad).toFixed(1), +(Math.asin(clamp(d[2], -1, 1)) / rad).toFixed(1)],
            p: [+p[0].toFixed(6), +p[1].toFixed(6), Math.round(p[2])], w: t.w
        } });
    }

    function shotsToSend() {
        while (recentShots.length && recentShots[0].until < Date.now()) recentShots.shift();
        return recentShots.length ? { f: recentShots.slice(-4).map(x => x.f) } : null;
    }

    function updateArms(now) {
        const car = missileCar();
        if (arms && (!car || arms.ang !== car.ang)) { arms.models.forEach(m => typeof m !== "string" && dropModel(m)); arms = null; }
        if (!car) return;
        if (!arms) arms = { ang: car.ang, loaded: car.conf.tubes.map(() => true), models: car.conf.tubes.map(() => null), wait: 0, lastShot: -1e9, reloadAt: 0 };
        const mine = arms;
        if (!arms.loaded.some(Boolean) && now >= arms.reloadAt) arms.loaded = arms.loaded.map(() => true);

        // 発射管の中のミサイル。蓋が閉じている間は見えないので描かない
        const open = (geofs.animation.values[car.conf.lid] || 0) > car.conf.lidOpen * 0.03;
        arms.loaded.forEach((full, i) => {
            const m = arms.models[i];
            if (full && !m) {
                arms.models[i] = "loading";
                loadMissile("sam").then(x => { if (arms === mine && mine.loaded[i] && mine.models[i] === "loading") mine.models[i] = x; else dropModel(x); })
                    .catch(e => log("ミサイルのモデルを読めません", e));
            } else if (m && m !== "loading") {
                m.show = full && open;
                if (m.show) { const p = tubePose(car.ac, car.conf, car.ang, i); m.modelMatrix = poseMatrix(p.pos, p.dir, p.up); }
            }
        });

        if (arms.wait) {
            const b = now > arms.wait ? { no: "発射できませんでした" } : fireBlock(car, now);
            if (!b) fire(car, now);
            else if (b.no) { arms.wait = 0; shotText = { text: b.no, until: now + 3000 }; }
            else if (b.lid) openLids(car.conf);
        }
    }

    /* ------------------------------------------------------------------ *
     *  警報装置: 自分が狙われている時に、どの機体に乗っていても出る
     *    ロックオン警報 : レーダー車が自分を目標に選んだ、または SAM がその目標情報を受け取った
     *    ミサイル接近警報: 自分へ向かうミサイルが飛んでいる
     * ------------------------------------------------------------------ */
    const lockers = new Map();          // 自分を狙っている車両のユーザーID -> { at, kind }
    const LOCK_LIFE_MS = 12000;         // 遠くの車両の情報は約10秒ごとにしか届かない

    // 届いたデータの中で、目標が自分になっているかを見る
    function noteLock(id, m) {
        const me = String(multiplayer.myId || "");
        const aimed = m && (m.k === "s" || m.k === "a" ? m.a : m.k === "r" && m.t ? m.t.i : "");
        if (me && String(aimed || "") === me) lockers.set(id, { at: Date.now(), kind: m.k }); else lockers.delete(id);
    }

    const warnKind = { r: "レーダー", s: "SAM", a: "対地ミサイル" };
    const clockOf = (turn) => (Math.round((((turn % 360) + 360) % 360) / 30) % 12 || 12) + "時";       // 12時 = 正面

    // これから加速する分も見込んで、その距離を飛ぶのにかかる秒数
    function secondsFor(t, meters, away, kind) {      // away = 自機がミサイルから遠ざかる速さ (m/s)
        let sec = 0;
        for (; meters > 0 && sec < MISSILE.maxSec; sec += 0.25) meters -= Math.max(50, missileSpeed(t + sec, kind) - away) * 0.25;
        return sec;
    }

    function threats() {
        const ac = geofs.aircraft.instance, own = ac.llaLocation, heading = (ac.htr && ac.htr[0]) || 0, locks = [], shots = [];
        for (const [id, x] of lockers) {
            const u = multiplayer.users && multiplayer.users[id], p = u && currentPosition(u);
            if (!p || Date.now() - x.at > LOCK_LIFE_MS) { lockers.delete(id); continue; }
            const rel = relative(own, p.lat, p.lon);
            locks.push({ kind: x.kind, km: rel.km, turn: rel.brg - heading, name: userName(u) });
        }
        for (const m of flights) {
            if (!m.atMe || m.done || m.decoy) continue;
            const c = Cesium.Cartographic.fromCartesian(cart(m.pos)), rel = relative(own, c.latitude / rad, c.longitude / rad);
            const km = Math.hypot(rel.km, (c.height - own[2]) / 1000);
            const me = targetNow(m), away = V3m.dot(me.vel, V3m.unit(V3m.sub(me.pos, m.pos)));
            shots.push({ km, turn: rel.brg - heading, up: Math.atan2(c.height - own[2], rel.km * 1000 || 1) / rad, sec: secondsFor(m.t, km * 1000, away, m.kind), kind: m.kind,
                flare: flareSide(me.vel.map(x => -x), V3m.sub(m.pos, me.pos)) });
        }
        return { locks: locks.sort((a, b) => a.km - b.km), shots: shots.sort((a, b) => a.km - b.km) };
    }

    let warnBox = null, warnScope = null, warnOn = false, warnFailed = false;
    function buildWarning() {
        const font = "font-family:" + FONT.replace(/"/g, "'") + ";";
        warnBox = {
            root: el("div", { style: "position:fixed;z-index:61;left:50%;top:110px;transform:translateX(-50%);pointer-events:none;display:none;padding:8px 20px;border:2px solid;border-radius:6px;text-align:center;line-height:1.6;" + font }),
            title: el("div", { style: "font-size:18px;font-weight:700;" }), text: el("div", { style: "font-size:14px;font-weight:600;" })
        };
        warnBox.root.append(warnBox.title, warnBox.text);
        warnScope = el("canvas", { width: 300, height: 300, style: "position:fixed;z-index:60;right:100px;top:70px;width:150px;height:150px;pointer-events:none;display:none;" });
        document.body.append(warnBox.root, warnScope);
    }

    // 方向を示す丸い表示器。上が機首の方向、内側ほど近い
    function drawWarnScope(t) {
        const x = warnScope.getContext("2d"), C = 150;
        x.clearRect(0, 0, 300, 300);
        x.fillStyle = "rgba(2,19,15,.85)"; x.strokeStyle = COL.dim; x.lineWidth = 3;
        x.beginPath(); x.arc(C, C, 144, 0, 7); x.fill(); x.stroke();
        x.beginPath(); x.arc(C, C, 72, 0, 7); x.stroke();
        x.beginPath();
        for (let a = 0; a < 360; a += 30) {
            const s = Math.sin(a * rad), c = Math.cos(a * rad);
            x.moveTo(C + 144 * s, C - 144 * c); x.lineTo(C + 130 * s, C - 130 * c);
        }
        x.stroke();
        x.strokeStyle = COL.text;
        x.beginPath(); x.moveTo(C, C - 16); x.lineTo(C + 11, C + 13); x.lineTo(C - 11, C + 13); x.closePath(); x.stroke();
        const at = (o) => { const r = 32 + 96 * clamp(o.km / MISSILE.maxKm, 0, 1); return [C + r * Math.sin(o.turn * rad), C - r * Math.cos(o.turn * rad)]; };
        x.textAlign = "center"; x.font = "700 26px " + FONT;
        const drawn = [];
        for (const o of t.locks) {
            let [px, py] = at(o);
            while (drawn.some(q => Math.abs(q[0] - px) < 34 && Math.abs(q[1] - py) < 34)) py += 36;     // 同じ場所の車両は下へずらす
            drawn.push([px, py]);
            x.strokeStyle = x.fillStyle = COL.orange; x.lineWidth = 3;
            x.strokeRect(px - 16, py - 16, 32, 32); x.fillText({ s: "S", a: "A" }[o.kind] || "R", px, py + 9);
        }
        for (const o of t.shots) {
            const [px, py] = at(o);
            x.strokeStyle = COL.foe; x.lineWidth = 2;
            x.beginPath(); x.moveTo(C, C); x.lineTo(px, py); x.stroke();
            x.fillStyle = COL.foe;
            x.beginPath(); x.moveTo(px, py - 15); x.lineTo(px + 12, py); x.lineTo(px, py + 15); x.lineTo(px - 12, py); x.closePath(); x.fill();
        }
    }

    /* ---- 警報音（GeoFSを消音にしている間は鳴らさない） ---- */
    let sound = null, beepAt = 0, beepHigh = false;
    function beep(hz, sec) {
        if (!WARN_VOLUME || (geofs.preferences && geofs.preferences.sound === false)) return;
        try {
            sound = sound || new (window.AudioContext || window.webkitAudioContext)();
            if (sound.state === "suspended") sound.resume();
            const o = sound.createOscillator(), v = sound.createGain(), t = sound.currentTime, top = 0.25 * clamp(WARN_VOLUME, 0, 1);
            o.type = "square"; o.frequency.value = hz;
            v.gain.setValueAtTime(0, t); v.gain.linearRampToValueAtTime(top, t + 0.005);
            v.gain.setValueAtTime(top, t + sec - 0.01); v.gain.linearRampToValueAtTime(0, t + sec);
            o.connect(v); v.connect(sound.destination); o.start(t); o.stop(t + sec);
        } catch (e) { /* 音が出せない環境では表示だけにする */ }
    }

    // 約0.1秒ごとに呼ばれる
    function updateWarning(now) {
        const t = WARNING && !damage ? threats() : { locks: [], shots: [] }, shot = t.shots[0], lock = t.locks[0];
        const away = WARNING && !damage && now < evadedUntil;       // フレアでかわした直後
        const on = !!(shot || lock || away);
        if (!on) {
            if (warnOn) { warnBox.root.style.display = warnScope.style.display = "none"; warnOn = false; }
            return;
        }
        if (!warnBox) buildWarning();
        if (!warnOn) beepAt = 0;
        warnOn = true;
        const s = warnBox.root.style, blink = Math.floor(now / 200) % 2 === 0;
        if (shot) {
            warnBox.title.textContent = "ミサイル接近" + (t.shots.length > 1 ? " ×" + t.shots.length : "");
            warnBox.text.textContent = clockOf(shot.turn) + "方向" + (shot.up > 15 ? "・上" : shot.up < -15 ? "・下" : "") + "　" + shot.km.toFixed(1) + "km　あと約" + Math.max(0, Math.round(shot.sec)) + "秒"
                + (FLARE.key && shot.km <= FLARE.maxKm && (shot.kind !== "agm" || AGM.flare) ? "　[" + FLARE.key.toUpperCase() + "] フレア（効果 " + { front: "大", side: "中", back: "小" }[shot.flare] + "）" : "");
            s.color = "#fff"; s.borderColor = COL.foe; s.background = blink ? "rgba(190,20,10,.92)" : "rgba(70,8,6,.88)";
        } else if (away) {
            warnBox.title.textContent = "回避成功";
            warnBox.text.textContent = "ミサイルがフレアへそれました";
            s.color = COL.green; s.borderColor = COL.green; s.background = "rgba(4,34,18,.88)";
        } else {
            const both = new Set(t.locks.map(x => x.kind));
            warnBox.title.textContent = "ロックオン警報";
            warnBox.text.textContent = [...both].map(k => warnKind[k]).join("・") + "　" + clockOf(lock.turn) + "方向　" + lock.km.toFixed(1) + "km　" + lock.name;
            s.color = COL.orange; s.borderColor = COL.orange; s.background = "rgba(40,26,6,.86)";
        }
        s.display = warnScope.style.display = "";
        const box = warnBox.root.getBoundingClientRect();       // 画面が狭いときは方向計を枠の下へ
        warnScope.style.top = (box.right > warnScope.offsetLeft ? Math.round(box.bottom) + 10 : 70) + "px";
        drawWarnScope(t);
        if (now >= beepAt) {
            if (shot) { beepHigh = !beepHigh; beep(beepHigh ? 1500 : 1050, 0.09); beepAt = now + (shot.sec < 5 ? 100 : 180); }
            else if (!away) { beep(800, 0.12); beepAt = now + 700; }
        }
    }

    function updateArmsHud(now) {
        if (!hud) return;
        if (strike) { updateStrikeHud(now); return; }
        const on = !!arms;
        hud.arm.style.display = on ? "" : "none";
        if (!on) return;
        const car = missileCar(), left = arms.loaded.filter(Boolean).length, fly = flights.filter(m => m.own && !m.done);
        const b = car && fireBlock(car, now);
        let msg = "", color = COL.text;
        if (shotText && now < shotText.until) { msg = shotText.text; color = shotText.hit ? COL.green : COL.orange; }
        else if (arms.wait) { msg = "発射準備 - " + ((b && b.wait) || ""); color = COL.orange; }
        else if (fly.length) msg = "飛翔中 " + fly.length + "発 / 目標まで " + (Math.min(...fly.map(m => m.dist)) / 1000).toFixed(1) + "km";
        else if (b && b.no) msg = b.no;
        else msg = "発射できます";
        hud.armCount.textContent = "残り " + left + " / " + arms.loaded.length + "発";
        hud.armText.textContent = msg; hud.armText.style.color = color;
        hud.armButton.style.opacity = b && b.no ? "0.5" : "1";
        hud.armButton.textContent = "発射" + fireKeyText;
    }

    // 飛んでいる自分のミサイルの目印
    function markFlight(m) {
        const scene = geofs.api.viewer.scene, cam = scene.camera, C = Cesium, pos = cart(m.pos);
        const front = C.Cartesian3.dot(C.Cartesian3.subtract(pos, cam.positionWC, new C.Cartesian3()), cam.directionWC) > 0;
        const project = C.SceneTransforms.worldToWindowCoordinates || C.SceneTransforms.wgs84ToWindowCoordinates;
        const q = front && project(scene, pos), r = scene.canvas.getBoundingClientRect();
        m.mark.style.display = q ? "" : "none";
        if (!q) return;
        m.mark.style.left = r.left + q.x * r.width / scene.canvas.clientWidth + "px";
        m.mark.style.top = r.top + q.y * r.height / scene.canvas.clientHeight + "px";
        m.mark.textContent = "◇ " + (m.dist < 1e6 ? (m.dist / 1000).toFixed(1) + "km" : "");
    }

    let missileLoopOn = false, missileAt = 0, missileFailed = false;
    function startMissileLoop() {
        if (missileLoopOn) return;
        missileLoopOn = true;
        missileAt = performance.now();
        (function loop() {
            requestAnimationFrame(loop);
            const now = performance.now(), dt = Math.min((now - missileAt) / 1000, 0.25);
            missileAt = now;
            try {
                if (!geofs.pause) {
                    updateArms(now);
                    for (const m of flights) {
                        for (let rest = dt; rest > 1e-4 && !m.done; rest -= 0.02) stepMissile(m, Math.min(rest, 0.02));
                        if (m.done) continue;
                        if (m.model) { m.model.show = true; m.model.modelMatrix = poseMatrix(m.pos, m.dir, V3m.unit(m.pos)); }
                        if (m.t < 5) puff("fire", V3m.add(m.pos, m.dir, -1.8), 2.2, 0.6, 0.12, 1);     // 噴射の炎
                        if (m.mark) markFlight(m);
                    }
                    for (let i = flights.length - 1; i >= 0; i--) if (flights[i].done) flights.splice(i, 1);
                    updateFires(dt);
                    updatePuffs(dt);
                }
                updateArmsHud(now);
            } catch (e) {
                if (!missileFailed) { missileFailed = true; console.error("[Type11 Live Radar] ミサイル", e); }
            }
        })();
    }

    document.addEventListener("keydown", (e) => {
        const key = strike ? STRIKE_KEY : FIRE_KEY;
        if (!key || !e.key || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.key.toLowerCase() !== key.toLowerCase()) return;
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable) return;
        if (strike) strikeKey(e.shiftKey); else if (missileCar()) requestFire();
    });

    // 目標の名前・方位・距離などを書き込む
    function fillTarget(ac, t) {
        const own = ac.llaLocation;
        const [lat, lon, alt] = predicted(t), rel = relative(own, lat, lon);
        const turn = ((rel.brg - ac.htr[0] + 540) % 360 + 360) % 360 - 180;
        const side = Math.abs(turn) < 3 ? "正面" : (turn > 0 ? "右 " : "左 ") + Math.abs(Math.round(turn)) + "°";
        const up = Math.atan2(alt - own[2] - rel.km * rel.km / 12.742, rel.km * 1000) / rad;
        const values = [pad(Math.round(rel.brg) % 360, 3) + "°（" + side + "）", rel.km.toFixed(1) + " km",
            Math.round(alt * 3.28084).toLocaleString() + " ft", Math.round(t.kt) + " kt", up.toFixed(1) + "°", aimText || "-"];
        hud.name.textContent = t.name + (t.aircraft ? " / " + t.aircraft : "");
        hud.rows.forEach((x, i) => { x.val.textContent = values[i]; });
        hud.markText.textContent = t.name + "  " + rel.km.toFixed(1) + "km";
    }

    function updateSam(ac) {
        if (!ac) {
            hudTarget = null;
            if (hud) hud.box.style.display = "none";
            return;
        }
        if (!hud) buildHud();
        hud.box.style.display = "";
        const own = ac.llaLocation, from = nearby(radars, own)[0];
        const t = from && from.info.target;
        hudTarget = t || null;
        outgoing = Object.assign({ v: 1, x: 1, e: +HIT_EFFECT, k: "s", a: t ? t.id : "" }, shotsToSend());
        if (samOf(ac).missile) startMissileLoop();
        hud.title.textContent = t ? "目標情報 受信中 ← " + userName(from.user) : "目標情報 待機中";
        hud.title.style.color = t ? COL.green : COL.orange;
        hud.name.style.display = t ? "" : "none";
        hud.rows.forEach(x => { x.d.style.display = t ? "flex" : "none"; });
        if (!t) return;

        fillTarget(ac, t);
    }

    /* ------------------------------------------------------------------ *
     *  レーダー車側: 検索パネル
     * ------------------------------------------------------------------ */
    let panel = null;
    const MAX_RESULTS = 20;
    const normalize = (x) => String(x).normalize("NFKC").toLowerCase();

    // 名前か機体名に、入力した語がすべて含まれる機体を返す。探知中のものを先に、近い順
    function searchTargets(query, own) {
        const words = normalize(query).split(/\s+/).filter(Boolean), list = [];
        for (const id in multiplayer.users || {}) {
            const u = multiplayer.users[id], p = currentPosition(u);
            if (!p || samCars.has(id)) continue;
            const name = userName(u), craft = aircraftName(u), key = normalize(name + " " + craft);
            if (words.every(w => key.includes(w))) list.push({ id, name, craft, found: tracks.has(id), member: isMember(id), foe: tracks.has(id) && canShoot(id, p.lat, p.lon), km: relative(own, p.lat, p.lon).km });
        }
        return list.sort((a, b) => b.foe - a.foe || b.found - a.found || b.member - a.member || a.km - b.km);
    }

    function select(id) { selected = id; lastDraw = 0; if (panel) panel.render(); }

    function buildPanel() {
        const near = document.querySelector('button[data-toggle-panel=".geofs-aircraft-list"]');
        const host = document.querySelector(".geofs-ui-left") || document.body;
        const button = el("button", { className: "mdl-button mdl-js-button geofs-f-standard-ui", textContent: "Radar", title: "レーダーで機体を検索して、近くの SAM へ情報を送る" });
        button.setAttribute("data-toggle-panel", ".t11-panel");
        if (near) near.after(button); else document.body.appendChild(button);

        const heading = (x) => el("h3", { textContent: x, style: "font-size:20px;line-height:1.4;margin:16px 0 8px;" });
        const small = "font-size:12px;line-height:1.6;margin:6px 0;overflow-wrap:anywhere;";
        const power = el("div", { style: small + "font-weight:bold;" });
        const input = el("input", { type: "search", placeholder: "コールサインか機体名で検索", style: "width:100%;box-sizing:border-box;padding:6px 8px;font-size:14px;" });
        const list = el("div", { style: "max-height:260px;overflow-y:auto;margin:6px 0;" });
        const count = el("div", { style: small });
        const target = el("div", { style: small + "font-size:14px;" });
        const clear = el("button", { type: "button", className: "mdl-button mdl-js-button mdl-button--raised", textContent: "選択を解除" });
        const sams = el("div", { style: small + "font-size:13px;" });
        const root = el("div", { className: "geofs-list geofs-toggle-panel t11-panel geofs-stopKeyboardPropagation" },
            heading("レーダー目標の検索"), power, input, list, count,
            heading("選択中の目標"), target, clear, heading("近くの SAM"), sams);
        root.setAttribute("data-noblur", "true");
        root.style.cssText = "padding:0 16px 16px;box-sizing:border-box;max-width:380px;";
        ["keydown", "keyup"].forEach(k => root.addEventListener(k, e => e.stopPropagation()));   // 入力が操縦に伝わらないようにする
        host.appendChild(root);

        const rows = new Map();     // 更新中のクリックが外れないよう、行の要素は使い回す
        function rowOf(id) {
            if (!rows.has(id)) {
                const name = el("span", { style: "min-width:0;overflow-wrap:anywhere;" }), km = el("span", { style: "white-space:nowrap;" });
                const b = el("button", { type: "button", style: "display:flex;width:100%;justify-content:space-between;gap:8px;padding:6px 8px;border:0;border-bottom:1px solid rgba(0,0,0,.12);text-align:left;font-size:13px;color:inherit;" }, name, km);
                b.addEventListener("click", () => { if (tracks.has(id)) select(selected === id ? null : id); });
                rows.set(id, { b, name, km });
            }
            return rows.get(id);
        }

        function render() {
            const own = geofs.aircraft.instance.llaLocation, on = rotating || !REQUIRE_ANTENNA;
            power.textContent = on ? "レーダー ON" : "レーダー OFF - X で空中線を展開し、Z で回すと探知を始めます";
            power.style.color = on ? "#1b8a3f" : "#b36b00";

            const found = searchTargets(input.value, own), shown = found.slice(0, MAX_RESULTS);
            const items = shown.map(f => {
                const r = rowOf(f.id);
                r.name.textContent = (f.member ? "◆ " : "") + f.name + " / " + f.craft;
                r.km.textContent = f.km < 10 ? f.km.toFixed(1) + "km" : Math.round(f.km) + "km";
                r.b.style.color = f.foe ? "#c62828" : "inherit";
                r.b.style.fontWeight = f.foe ? "bold" : "normal";
                r.b.disabled = !f.found;
                r.b.title = f.foe ? "ミサイルで撃てる相手です" : f.found ? "この機体を選ぶ" : "レーダーが探知していません";
                r.b.style.opacity = f.found ? "1" : "0.45";
                r.b.style.cursor = f.found ? "pointer" : "default";
                r.b.style.background = f.id === selected ? "rgba(255,193,7,.45)" : "transparent";
                return r.b;
            });
            if (items.length !== list.children.length || items.some((b, i) => list.children[i] !== b)) list.replaceChildren(...items);
            for (const id of rows.keys()) if (!multiplayer.users[id]) rows.delete(id);
            count.textContent = !found.length ? "見つかりませんでした。" : "探知中 " + found.filter(f => f.found).length + "機 / 該当 " + found.length + "機"
                + (shown.some(f => !f.found) ? "。薄い行は探知していない機体です。" : "。")
                + " 赤い文字はミサイルで撃てる相手、◆はこのアドオンを入れている人です。";

            const u = selected && multiplayer.users[selected], cars = nearby(samCars, own);
            clear.style.display = selected ? "" : "none";
            if (!selected) target.textContent = "なし。上の一覧か、レーダー画面の機影をクリックして選びます。";
            else if (!u) target.textContent = "見失いました（退出した可能性があります）。";
            else {
                const p = currentPosition(u), rel = p && relative(own, p.lat, p.lon);
                target.textContent = userName(u) + " / " + aircraftName(u) + (rel ? " - 方位 " + pad(Math.round(rel.brg) % 360, 3) + "°、" + rel.km.toFixed(1) + "km、"
                    + Math.round(p.alt * 3.28084).toLocaleString() + "ft、" + Math.round(p.kt) + "kt" : "") + (tracks.has(selected) ? "" : "（探知していません）");
            }
            sams.replaceChildren(...(cars.length ? cars.map(c => el("div", {
                textContent: userName(c.user) + " / " + aircraftName(c.user) + "（" + c.km.toFixed(1) + "km）: "
                    + (!sendingTarget() ? "目標の選択待ち" : c.info.ack === selected ? "受信を確認" : "送信中…")
            })) : [el("div", { textContent: LINK_KM + "km以内に、このアドオンを入れた SAM Car / SAM Track はいません。" })]));
        }
        input.addEventListener("input", render);
        input.addEventListener("keydown", (e) => {      // Enterで、いちばん近い探知中の機体を選ぶ
            if (e.key !== "Enter" || e.isComposing || !input.value.trim()) return;
            const first = searchTargets(input.value, geofs.aircraft.instance.llaLocation).find(f => f.found);
            if (first) select(first.id);
        });
        clear.addEventListener("click", () => select(null));
        setInterval(() => { try { if (root.offsetParent && activeModel) render(); } catch (e) { log("検索欄の更新エラー", e); } }, 1000);
        panel = { button, root, render };
    }

    function showPanel(on) {
        if (!panel) { if (!on) return; buildPanel(); }
        panel.button.style.display = on ? "" : "none";
        if (!on) panel.root.style.display = "none"; else if (panel.root.style.display === "none") panel.root.style.display = "";
    }

    // 後部席のカメラなのに車両が見つからない状態が続いたら、1回だけ自動で出す
    let missingSince = 0, diagShown = false;
    function watchMissing() {
        const inSeat = /^FireControl/.test((geofs.camera && geofs.camera.currentModeName) || "");
        if (!inSeat || diagShown) { missingSince = 0; return; }
        if (!missingSince) missingSince = Date.now();
        if (Date.now() - missingSince > 8000) { diagShown = true; showDiagnosis(); }
    }

    // ミサイルのモデル（type11samammo1.glb から1発分を取り出したもの。弾頭が +Z、上が +Y、原点は中心）
    const MISSILE_GLB = "Z2xURgIAAAAAawAA3AMAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3sibm9kZXMiOlswXX1dLCJub2RlcyI6W3sibWVzaCI6MCwibmFtZSI6Im1pc3NpbGUifV0sIm1lc2hlcyI6W3sicHJpbWl0aXZlcyI6W3siYXR0cmlidXRlcyI6eyJQT1NJVElPTiI6MCwiTk9STUFMIjoxfSwiaW5kaWNlcyI6MiwibWF0ZXJpYWwiOjB9XX1dLCJtYXRlcmlhbHMiOlt7ImRvdWJsZVNpZGVkIjp0cnVlLCJuYW1lIjoibWlzc2lsZSIsInBick1ldGFsbGljUm91Z2huZXNzIjp7ImJhc2VDb2xvckZhY3RvciI6WzAuMDI0NzM4MDk3NTYzMzg1OTYzLDAuMDI0NzM4MDk3NTYzMzg1OTYzLDAuMDI0NzM4MDk3NTYzMzg1OTYzLDFdLCJtZXRhbGxpY0ZhY3RvciI6MCwicm91Z2huZXNzRmFjdG9yIjowLjV9fV0sImFjY2Vzc29ycyI6W3siYnVmZmVyVmlldyI6MCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjk2OCwidHlwZSI6IlZFQzMiLCJtaW4iOlstMC4yMDM5MTI5ODgzMDUwOTE4NiwtMC4yMDM5MTMwMDMyMDYyNTMwNSwtMS4zOTQ3NjUzNzcwNDQ2Nzc3XSwibWF4IjpbMC4yMDM5MTI5ODgzMDUwOTE4NiwwLjIwMzkxMzAwMzIwNjI1MzA1LDEuMzk0NzY1Mzc3MDQ0Njc3N119LHsiYnVmZmVyVmlldyI6MSwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjk2OCwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjIsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50IjoxNTcyLCJ0eXBlIjoiU0NBTEFSIn1dLCJidWZmZXJWaWV3cyI6W3siYnVmZmVyIjowLCJieXRlT2Zmc2V0IjowLCJieXRlTGVuZ3RoIjoxMTYxNiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjExNjE2LCJieXRlTGVuZ3RoIjoxMTYxNiwidGFyZ2V0Ijoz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QgJPAkICPwJsAWoBWQFsAVkBXAF4AXUBagF4AWoBbAFbAl4CUgJbAlICTwJcAnkBbgFcAm4BUQI+AlsBawE+AmsBTgJJAmYBcAFJAnABUwJUAnEBdAFUAnQBVwJLAmgBZAFLAmQBRwJGAmMBYAFGAmABQwJKAk0CSAJKAkgCRQJnAWUBXwFnAV8BYgFyAW8BZQFyAWUBZwFVAlgCTQJVAk0CSgJWAnMBaQFWAmkBTAJEAmEBZgFEAmYBSQKqA6wDoAOqA6ADnQOcA58DhwOcA4cDgwOCA4QDXAOCA1wDWQNYA1oDMgNYAzIDLwMuAzADBAMuAwQDAQMAAwIDwgIAA8ICvwK+AsAChAK+AoQCgQKAAoICzwGAAs8BzAHKAc0BQAHKAUABPAE7AT4BAgE7AQIB/gD9AAABwAD9AMAAvAC7AL4AkgC7AJIAjgCNAJAAaACNAGgAZABjAGYAPgBjAD4AOgA5ADwAJAA5ACQAIAAfACIAGwAfABsAGAAZAB0AKQAZACkAJgAnACsAQwAnAEMAQABBAEUAbQBBAG0AagBrAG8AlwBrAJcAlACVAJkAxQCVAMUAwgDDAMcABwHDAAcBBAEFAQoBRgEFAUYBQgFDAUcBBAJDAQQCAQIDAgYCiQIDAokChwKIAowCyAKIAsgCxQLGAskCCQPGAgkDBwMIAwsDNwMIAzcDNQM2AzkDYQM2A2EDXwNgA2MDiwNgA4sDiQOGA54DjwOGA48DbwOKA44DpgOKA6YDowOkA6cDrgOkA64DqwOiA6kDmwObA4EDVwNXAy0D/wL/Ar0CfwJ/AssBPQE9Af8AvQC9AI8AZQBlADsAIQAhABoAKAAoAEIAbABsAJYAxADEAAYBRAFEAQIChgKGAsQCBgMGAzQDXgNeA4gDogOiA5sDVwNXA/8CfwJ/Aj0BvQC9AGUAIQAhACgAbABsAMQARAFEAYYCBgMGA14DogOiA1cDfwJ/Ar0AIQAhAGwARAFEAQYDogOiA38CIQAhAEQBogM2ADAASAA2AEgATwDBAAEBCwHBAAsBywCYAHAAeACYAHgAqABiAzoDJANiAyQDVAOFAsECtQKFArUCeQIcACMAMQAcADEALQCKAgcC/wGKAv8BewJdA4UDbQNdA20DUQOTAL8AyQCTAMkApQDGAJoAqQDGAKkAzQCMA2QDVQOMA1UDcQPQAYMCdwLQAXcC0wEqAB4ALwAqAC8ANQDHAosCfQLHAn0CuQIzA1sDTwMzA08DHwNpAJEAowBpAKMAcwAIAcgAzwAIAc8ADwGlA40DcwOlA3MDkwNBAc4B0QFBAdEBSwFEACwANwBEADcAVwAKA8oCuwIKA7sC+wIFAzEDHgMFAx4D+gI/AGcAcQA/AHEAVQBFAQkBEQFFAREBTQGhA60DlwOhA5cDkQOvA6gDlQOvA5UDmQMDAT8BSQEDAUkBDQFuAEYAWQBuAFkAdQA4AwwD/gI4A/4CIgPDAgMD9wLDAvcCtwIlAD0AUwAlAFMAMwAFAkgBTwEFAk8B/QGwAIAAuQCwALkA1QAgA1ADSAMgA0gDGAOUA3QDbAOUA2wDegNYADgAUQBYAFEAXwD5Ah0DFgP5AhYD6gKaA5YDfAOaA3wDgAN2AFoAYQB2AGEAfQC4AvgC6AK4AugCqAKnAHcAfwCnAH8ArwB6ArYCpgJ6AqYCcgLOAKoAsQDOALEA3QDUAXgCbwLUAW8C1wEQAdAA3wAQAd8AHwFMAdIB1QFMAdUBUwFOARIBIQFOASEBVQEOAUoBUQEOAVEBHQH+AVABWAH+AVgB+gHMAAwBGwHMABsB2wB8AgAC/AF8AvwBdAKmAMoA2QCmANkArQC6An4CdgK6AnYCqgJ0AKQAqwB0AKsAewD8ArwCrAL8AqwC7AJWAHIAeQBWAHkAXQCSA5gDfwOSA38DeAMhA/0C7gIhA+4CGgM0AFQAWwA0AFsATQBwA5ADdgNwA3YDaANTAyMDHANTAxwDTAMuADIASwAuAEsARwBSA24DZgNSA2YDSgNyA1YDTgNyA04DagOHATEBgQGHAYEBjwFxAqUClQJxApUCYQLeALIA1wDeANcA8QDYAXACXwLYAV8C2wEgAeAA8wAgAfMALwFUAdYB2QFUAdkBhQFWASIBMgFWATIBiAEeAVIBgwEeAYMBLQH5AVcBigH5AYoB9gHcABwBKwHcACsB7wBzAvsB+AFzAvgBZAKuANoA7QCuAO0A0wCpAnUCZgKpAmYCmgJ8AKwA0QB8ANEAtQDrAqsCnALrApwC2AJeAHoAswBeALMAnQB3A30DRQN3A0UDPgMZA+0C2gIZA9oC9AJOAFwAmwBOAJsAhwBnA3UDPANnAzwDKANLAxsD9gJLA/YCEgNJAEwAhQBJAIUAgQBJA2UDJgNJAyYDEANpA00DFANpAxQDKgNQAEoAggBQAIIAiQAXA0cDDgMXAw4D8gJ5A2sDLAN5AywDQANgAFIAiwBgAIsAnwDpAhUD8ALpAvAC1gJ+A3sDQgN+A0IDRgN+AGIAoQB+AKEAtwCnAucC1AKnAtQCmAIWASQBsgEWAbIBrQEuAYQBiwEuAYsBfQH1AYkBkgH1AZIB8gHwACwBewHwAHsBNQFjAvcB9AFjAvQBOgLUAO4AMwHUADMBJQGZAmUCPAKZAjwCbAK2ANIAIwG2ACMBFQHXApsCbgLXAm4CkgKeALQAEwGeABMB9wA9A0MD5QI9A+UC3gLzAtkClALzApQCogKIAJwA9QCIAPUA5wAnAzsD3AInA9wCzgIRA/UCpAIRA6QCsgKDAIYA5QCDAOUA4QAPAyUDzAIPA8wCsAIpAxMDtAIpA7QC0AKKAIQA4gCKAOIA6QDxAg0DrgLxAq4CoAI/AysD0gI/A9IC4AKgAIwA6wCgAOsA+QDVAu8CngLVAp4CkAJEA0ED4gJEA+IC5gK4AKIA+wC4APsAFwGXAtMCjgKXAo4CagLWALoAGQHWABkBJwFiApYCaAJiAmgCOALyANgAKQHyACkBNwHcAWACNQLcATUC3wEwAfQAOQEwATkBfwGGAdoB3QGGAd0BjQEmAiwCMgIyAi8CKQIpAiMCHQIdAhcCEQIRAgsC6gHqAckBwwHDAb0BtwG3AbEBqwGrAaUBmQGZAaIBqAGoAa4BtAG0AboBwAHAAcYB5wHnAQgCDgIOAhQCGgIaAiACJgImAjICKQIpAh0CEQIRAuoBwwHDAbcBqwGrAZkBqAGoAbQBwAHAAecBDgIOAhoCJgImAikCEQIRAsMBqwGrAagBwAHAAQ4CJgImAhECqwGrAcABJgKRAm0CEwKRAhMCGAL4ABQBrAH4AKwBpwHdAuMCMwLdAjMCLgKhApMCGQKhAhkCHgLoAPYApgHoAKYBoQHNAtsCLQLNAi0CKAKxAqMCHwKxAh8CJALjAOYAoAHjAKABlwGvAssCJwKvAicCIgLPArMCJQLPAiUCKgLqAOQAmAHqAJgBowGfAq0CIQKfAiECHALfAtECKwLfAisCMAL6AOwApAH6AKQBqQGPAp0CGwKPAhsCFgLkAuECMQLkAjECNAIYAfwAqgEYAaoBrwFpAo0CFQJpAhUCEAIoARoBsAEoAbABtQE3AmcCDwI3Ag8CCgI4ASoBtgE4AbYBuwHgATYCCQLgAQkC6AGAAToBvAGAAbwBwQGOAd4B5gGOAeYBxQGQAYIBwgGQAcIBxwF+AYwBxAF+AcQBvwHxAZEByAHxAcgB6QE2AXwBvgE2Ab4BuQE5AvMB6wE5AusBDAImATQBuAEmAbgBswFrAjsCDQJrAg0CEgLiAewBwgPiAcIDvQO+A8QDxwO+A8cDwQPjAe4BCgDjAQoABAADAAkABgADAAYAAADhAeQBBQDhAQUAAQDvAe0BCADvAQgACwDFA8MD7QHFA+0B7wG8A78D5AG8A+QB4QHAA8YD8AHAA/AB5QECAAcA7AECAOwB4gGUAZUBswOUAbMDsQOyA7UDuwOyA7sDuAOaAZ0BFgCaARYAEwASABUADwASAA8ADACTAZsBFACTARQADQCeAZYBEQCeAREAFwC5A7QDlgG5A5YBngGwA7YDmwGwA5sBkwG3A7oDnwG3A58BnAEOABAAlQEOAJUBlAE=";
    // 飛んでいく AGM-114（ammomq91.glb から1発分を取り出したもの。弾頭が +Z、上が +Y、原点は中心）
    const AGM_GLB = "Z2xURgIAAABstQAA6AoAAEpTT057ImFzc2V0Ijp7InZlcnNpb24iOiIyLjAifSwic2NlbmUiOjAsInNjZW5lcyI6W3sibm9kZXMiOlswXX1dLCJub2RlcyI6W3sibWVzaCI6MCwibmFtZSI6ImFnbTExNCJ9XSwibWVzaGVzIjpbeyJwcmltaXRpdmVzIjpbeyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjowLCJOT1JNQUwiOjEsIlRFWENPT1JEXzAiOjJ9LCJpbmRpY2VzIjozLCJtYXRlcmlhbCI6MH0seyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjo0LCJOT1JNQUwiOjV9LCJpbmRpY2VzIjo2LCJtYXRlcmlhbCI6MX0seyJhdHRyaWJ1dGVzIjp7IlBPU0lUSU9OIjo3LCJOT1JNQUwiOjh9LCJpbmRpY2VzIjo5LCJtYXRlcmlhbCI6Mn1dfV0sIm1hdGVyaWFscyI6W3siZG91YmxlU2lkZWQiOnRydWUsInBick1ldGFsbGljUm91Z2huZXNzIjp7ImJhc2VDb2xvclRleHR1cmUiOnsiaW5kZXgiOjB9LCJtZXRhbGxpY0ZhY3RvciI6MCwicm91Z2huZXNzRmFjdG9yIjowLjV9fSx7ImRvdWJsZVNpZGVkIjp0cnVlLCJwYnJNZXRhbGxpY1JvdWdobmVzcyI6eyJiYXNlQ29sb3JGYWN0b3IiOlswLjAxNjgwNzM3NzMzODQwOTQyNCwwLjAxNzY0MTk1OTcxMTkwOTI5NCwwLjAyMjE3Mzg4NTI1NjA1MjAxNywxXSwibWV0YWxsaWNGYWN0b3IiOjAsInJvdWdobmVzc0ZhY3RvciI6MC41fX0seyJkb3VibGVTaWRlZCI6dHJ1ZSwicGJyTWV0YWxsaWNSb3VnaG5lc3MiOnsiYmFzZUNvbG9yRmFjdG9yIjpbMC4xNzc4ODg0NTMwMDY3NDQzOCwwLjIyMzIyODAwNzU1NTAwNzkzLDAuMjg3NDQwODk2MDM0MjQwNywxXSwibWV0YWxsaWNGYWN0b3IiOjAsInJvdWdobmVzc0ZhY3RvciI6MC41fX1dLCJhY2Nlc3NvcnMiOlt7ImJ1ZmZlclZpZXciOjAsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo4OTAsInR5cGUiOiJWRUMzIiwibWluIjpbLTAuMTEzMzMzMTUwNzQ0NDM4MTcsLTAuMTE0MDg0ODMyMzcwMjgxMjIsLTAuOTU3NzE4ODQ5MTgyMTI4OV0sIm1heCI6WzAuMTEyMzQyMTQ5MDE5MjQxMzMsMC4xMTUyMTMxNzA2NDc2MjExNSwwLjk2MjI1MjkxNDkwNTU0ODFdfSx7ImJ1ZmZlclZpZXciOjEsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo4OTAsInR5cGUiOiJWRUMzIn0seyJidWZmZXJWaWV3IjoyLCJjb21wb25lbnRUeXBlIjo1MTI2LCJjb3VudCI6ODkwLCJ0eXBlIjoiVkVDMiJ9LHsiYnVmZmVyVmlldyI6MywiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjEzMzIsInR5cGUiOiJTQ0FMQVIifSx7ImJ1ZmZlclZpZXciOjQsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo5OCwidHlwZSI6IlZFQzMiLCJtaW4iOlstMC4xMjA0NTQ1Mjc0Mzc2ODY5MiwtMC4xMjA0ODk1Njc1MTgyMzQyNSwtMC45NjIyNTI5MTQ5MDU1NDgxXSwibWF4IjpbMC4xMjA0NTQ1Mjc0Mzc2ODY5MiwwLjEyMDQ4OTU2NzUxODIzNDI1LC0wLjI4NTIyNDI1ODg5OTY4ODddfSx7ImJ1ZmZlclZpZXciOjUsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo5OCwidHlwZSI6IlZFQzMifSx7ImJ1ZmZlclZpZXciOjYsImNvbXBvbmVudFR5cGUiOjUxMjMsImNvdW50IjoxNjgsInR5cGUiOiJTQ0FMQVIifSx7ImJ1ZmZlclZpZXciOjcsImNvbXBvbmVudFR5cGUiOjUxMjYsImNvdW50Ijo3NCwidHlwZSI6IlZFQzMiLCJtaW4iOlstMC4xMDU1MTEwMjQ1OTQzMDY5NSwtMC4xMDI1NzkyMDYyMjgyNTYyMywwLjUzMTk2MDMwODU1MTc4ODNdLCJtYXgiOlswLjEwMjc2MTY2MzQ5NjQ5NDMsMC4xMDU3MDk0ODU3MDk2NjcyLDAuNjY3MzA0MDk4NjA2MTA5Nl19LHsiYnVmZmVyVmlldyI6OCwiY29tcG9uZW50VHlwZSI6NTEyNiwiY291bnQiOjc0LCJ0eXBlIjoiVkVDMyJ9LHsiYnVmZmVyVmlldyI6OSwiY29tcG9uZW50VHlwZSI6NTEyMywiY291bnQiOjEyMCwidHlwZSI6IlNDQUxBUiJ9XSwiaW1hZ2VzIjpbeyJidWZmZXJWaWV3IjoxMCwibWltZVR5cGUiOiJpbWFnZS9qcGVnIn1dLCJzYW1wbGVycyI6W3sibWFnRmlsdGVyIjo5NzI5LCJtaW5GaWx0ZXIiOjk5ODcsIndyYXBTIjoxMDQ5Nywid3JhcFQiOjEwNDk3fV0sInRleHR1cmVzIjpbeyJzYW1wbGVyIjowLCJzb3VyY2UiOjB9XSwiYnVmZmVyVmlld3MiOlt7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MCwiYnl0ZUxlbmd0aCI6MTA2ODAsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoxMDY4MCwiYnl0ZUxlbmd0aCI6MTA2ODAsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjoyMTM2MCwiYnl0ZUxlbmd0aCI6NzEyMCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjI4NDgwLCJieXRlTGVuZ3RoIjoyNjY0LCJ0YXJnZXQiOjM0OTYzfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzExNDQsImJ5dGVMZW5ndGgiOjExNzYsInRhcmdldCI6MzQ5NjJ9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjozMjMyMCwiYnl0ZUxlbmd0aCI6MTE3NiwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjMzNDk2LCJieXRlTGVuZ3RoIjozMzYsInRhcmdldCI6MzQ5NjN9LHsiYnVmZmVyIjowLCJieXRlT2Zmc2V0IjozMzgzMiwiYnl0ZUxlbmd0aCI6ODg4LCJ0YXJnZXQiOjM0OTYyfSx7ImJ1ZmZlciI6MCwiYnl0ZU9mZnNldCI6MzQ3MjAsImJ5dGVMZW5ndGgiOjg4OCwidGFyZ2V0IjozNDk2Mn0seyJidWZmZXIiOjAsImJ5dGVPZmZzZXQiOjM1NjA4LCJieXRlTGVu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fQB6AHsAfwCEAHsAhACBAIIAhgCLAIIAiwCIAIkAjQCSAIkAkgCPAJAAlACZAJAAmQCWAJcAmwCgAJcAoACdAJ4AogCoAJ4AqACkAKUAqQCwAKUAsACrAKwAsQC5AKwAuQC0ALMAuADAALMAwAC8ALsAvgDHALsAxwDDAMIAxQDOAMIAzgDKAMkAzADVAMkA1QDRANAA0wDcANAA3ADYAD0ANgAEAT0ABAEIAdcA2gDjANcA4wDfAN4A4QAGAN4ABgACAN0AAAAHAAcADgAVABUAHQAkACQAKwAyADIAOQBAAEAARwBOAE4AVQBcAFwAYwBrAGsAcgB5AHkAgACHAIcAjgCVAJUAnACjAKMAqgCyALIAugDBAMEAyADPAM8A1gDdAN0ABwAVABUAJAAyADIAQABOAE4AXABrAGsAeQCHAIcAlQCjAKMAsgDBAMEAzwDdAN0AFQAyADIATgBrAGsAhwCjAKMAwQDdAN0AMgBrAGsAowDdAAYBAgGHAQYBhwGLAXwAdwApAXwAKQErAb8AtQBOAb8ATgFTASAAGwD0ACAA9AD2AGEAWAAWAWEAFgEdAZ8AmgA9AZ8APQE/AeIA2QBhAeIAYQFnAUQAPAAHAUQABwEMAYMAfgAtAYMALQEvAcYAvQBRAcYAUQFXAScAIgD4ACcA+AD6AGkAXwAbAWgAGgEhAaYAoQBBAaYAQQFEAQoAAwDlAAoA5QDpAAUA4ABlAQUAZQHnAEwAQwALAUwACwEQAYoAhQAxAYoAMQEzAc0AxABVAc0AVQFbAS4AKQD8AC4A/AD+AHAAZgAfAXAAHwElAa4ApwBGAa0ARQFJAREADADrABEA6wDtAFMASgAOAVMADgEUAZEAjAA1AZEANQE3AdQAywBZAdQAWQFfATUAMAAAATUAAAEDAXUAbgAjAXUAIwEnAbcArwBLAbYASgFPARkAEwDwABgA7wDyAFoAUQASAVoAEgEYAZgAkwA5AZgAOQE7AdsA0gBdAdsAXQFjAZUBkAEWApUBFgIbAj4BPAHBAT4BwQHEAQoBBQGKAQoBigGPAUIBQAHFAUIBxQHIAQ8BCQGOAQ8BjgGTAUcBQwHJAUcByQHMARMBDQGSARMBkgGXAU0BSAHNAU0BzQHRARcBEQGWARcBlgGbAVIBTAHQAVIB0AHVARwBFQGaARwBmgGfAVYBUAHUAVYB1AHZASABGQGeASABngGjAegA5ABpAegAaQFtAVoBVAHYAVoB2AHdASQBHgGhASQBoQGnAewA6gBvAewAbwFxAV4BWAHcAV4B3AHhASYBIgGlASYBpQGpAfEA7gBzAfEAcwF2AWIBXAHgAWIB4AHmASoBKAGrASoBqwGtAfUA8wB3AfUAdwF6AWYBYAHjAWYB4wHrAS4BLAGvAS4BrwGyAfkA9wB7AfkAewF+AeYAZAHoAeYA6AFrATIBMAG0ATIBtAG4Af0A+wB/Af0AfwGCATYBNAG5ATYBuQG8AQEB/wCDAQEBgwGGAToBOAG9AToBvQHAASYCIAKsAiYCrAKxAs8BywFTAs8BUwJYApkBlAEaApkBGgIfAtMBzgFXAtMBVwJcAp0BmAEeAp0BHgIjAtcB0gFbAtcBWwJhAqIBnAEiAqIBIgInAmwBaAHtAWwB7QHxAdsB1gFgAtsBYAJlAqYBoAElAqYBJQIrAnABbgHzAXAB8wH1Ad8B2gFkAt8BZAJqAqgBpAEpAqgBKQItAnQBcgH3AXQB9wH6AeQB3gFoAuUBaQJvAqwBqgEvAqwBLwIxAngBdQH7AXgB+wH+AekB4gFsAuoBbQJzArEBrgE0ArABMwI2AnwBeQH/AXwB/wECAmoB5wFxAmoBcQLvAbUBswE4ArYBOQI8AoABfQEDAoABAwIGAroBtwE9AroBPQJAAoQBgQEHAoQBBwIKAr4BuwFBAr4BQQJEAokBhQELAokBCwIPAsIBvwFFAsIBRQJJAo0BiAEOAo0BDgITAsYBwwFKAsYBSgJNApEBjAESApEBEgIXAsoBxwFOAsoBTgJSAroCuAI+A7oCPgNAA/AB7AF1AvABdQJ6AmMCXQLqAmMC6gLwAioCJAKwAioCsAK1AvQB8gF7AvQBewJ+AmcCYgLvAmcC7wL0AiwCKAK0AiwCtAK3AvgB9gF/AvgBfwKCAm4CZgLzAm4C8wL4AjACLgK5AjACuQK8AvwB+QGDAvwBgwKHAnICawL3AnIC9wL9AjUCMgK9AjUCvQLBAgAC/QGIAgACiAKLAu4BcAL8Au4B/AJ3AjoCNwLCAjoCwgLFAgQCAQKMAgQCjAKPAj4COwLGAj4CxgLJAggCBQKQAggCkAKTAkICPwLKAkICygLNAg0CCQKUAg0ClAKYAkYCQwLOAkcCzwLSAhECDAKXAhEClwKdAksCSALTAksC0wLWAhUCEAKcAhUCnAKhAk8CTALXAlAC2ALcAhkCFAKgAhkCoAKlAlYCUQLeAlUC3QLiAh0CGAKkAh0CpAKpAloCVALhAloC4QLnAiECHAKoAiECqAKtAl8CWQLmAl4C5QLrAgUDAgP+Av8CdwNzA3IDbgNqA2sDZQNhA2IDXQNaA1oDVQNSA1EDTgNKA0sDRwNEA0MDPwM7AzwDOAM0AzUDMAMtAywDKQMlAyYDIgMeAx4DGgMWAxcDEgMOAw8DCQMGAwUD/gJxA3EDaQNgA2ADWQNRA1EDSgNDA0MDOwMzAzMDLAMlAyUDHQMVAxUDDQMFAwUDcQNgA2ADUQNDA0MDMwMlAyUDFQMFAwUDYANDA0MDJQMFA4QCgQILA4UCDAMQA/oC9QJ0A/sCdQN5A74CuwJBA78CQgNFA4kChgIRA4kCEQMTA3YC+QJ4A3YCeAMBA8MCwAJGA8MCRgNIA40CigIUA40CFAMYA8cCxAJJA8cCSQNMA5ECjgIZA5ECGQMbA8sCyAJNA8sCTQNPA5YCkgIcA5YCHAMhA9ACzAJQA9ACUANTA5oClQIfA5sCIAMkA9QC0QJUA9QCVANWA58CmQIjA58CIwMoA9oC1QJYA9kCVwNbA6MCngInA6MCJwMrA+AC2wJcA+ACXANfA6cCogIqA6cCKgMvA+QC3wJeA+QCXgNkA6sCpgIuA6sCLgMyA+kC4wJjA+kCYwNoA68CqgIxA68CMQM3A3gCdAIAA3gCAAMDA+0C6AJmA+4CZwNtA7MCrgI2A7MCNgM6A3wCeQIEA3wCBAMHA/IC7AJsA/ICbANwA7YCsgI5A7YCOQM9A4ACfQIIA4ACCAMKA/YC8QJvA/YCbwN2A/T80j0zk/W9gmvUvvT80j0zk/W9gmvUvvT80j0zk/W9gmvUvvT80j0zk/W9gmvUvlQ79T0EZtO92mvUvlQ79T0EZtO92mvUvlQ79T0EZtO92mvUvk9G9r0NltQ9rLHUvk9G9r0NltQ9rLHUvk9G9r0NltQ9rLHUvk9G9r0NltQ9rLHUvu8H1L08w/Y9A7LUvu8H1L08w/Y9A7LUvu8H1L08w/Y9A7LUvg0I1D08w/a94KZevw0I1D08w/a94KZevw0I1D08w/a94KZev25G9j0NltS9DKdev25G9j0NltS9DKdev25G9j0NltS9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";

    let lastDraw = 0, activeModel = null, foundAt = 0, drawn = false, reported = false, started = false, sweepHooked = false;

    // 映せない理由を1回だけ画面に出す
    function report(reason, e) {
        if (e) console.error("[Type11 Live Radar]", e);
        if (!reported) { reported = true; notify("映せません - " + reason); showDiagnosis(); }
    }

    setInterval(() => {
        try {
            if (!window.geofs || !window.multiplayer || !geofs.animation) return;
            if (!(geofs.aircraft && geofs.aircraft.instance && geofs.aircraft.instance.llaLocation)) return;
            if (!started) { started = true; notify("v2.14 起動。" + (HIT_EFFECT ? "ミサイルが命中すると、やり直すまでエンジンと操縦が止まります（設定 HIT_EFFECT で無効にできます）" : "ミサイルの影響を受けない設定です")); }
            hookUpdates();
            try { updateWarning(performance.now()); } catch (e) { if (!warnFailed) { warnFailed = true; console.error("[Type11 Live Radar] 警報", e); } }
            hookSend();
            updatePods();

            const v = getVehicle();
            if (!v) {
                if (activeModel) {
                    activeModel = null; tracks.clear(); lastSweep = lastAz = null;
                    rotating = false; selected = null; showPanel(false);
                }
                outgoing = { v: 1, x: 1, e: +HIT_EFFECT, k: "p" };
                updateSam(samOf(geofs.aircraft.instance) ? geofs.aircraft.instance : null);
                updateStrike(geofs.aircraft.instance);
                watchMissing();
                return;
            }
            const now = Date.now();
            if (activeModel !== v.model) {
                activeModel = v.model;
                tracks.clear(); nextNo = 1; lastSweep = lastAz = null; lastFull = 0; lastDraw = 0;
                foundAt = now; drawn = reported = false;
                log("Type11 Radar Track を検出");
                selected = null;
                updateSam(null);
                updateStrike(null);
                showPanel(true);
                if (!sweepHooked) { sweepHooked = true; geofs.api.viewer.scene.preRender.addEventListener(showSweep); }
            }
            const radar = radarTick(v, now);
            if (damage && damage.burn) { rotating = false; tracks.clear(); }        // 炎上したらレーダーも消える
            outgoing = buildTarget() || { v: 1, x: 1, e: +HIT_EFFECT, k: "p" };
            if (now - lastDraw < DRAW_MS || (drawn && !cameraNear(v))) return;
            const tex = getScreenTexture(v);
            if (!tex || (tex.isDestroyed && tex.isDestroyed())) {
                if (now - foundAt > 15000) report("画面のテクスチャが見つかりません");
                return;
            }
            lastDraw = now;
            draw(v, radar, now);
            upload(tex);
            if (!drawn) { drawn = true; notify("実況表示に切り替えました"); }
        } catch (e) {
            report(e && e.message, e);
        }
    }, TICK_MS);
})();
