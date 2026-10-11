#!/usr/bin/env node
/**
 * Tài xế bot: lái một tài xế giả lập (driver-simulator) nhận và giao hết các
 * chuyến được dispatcher offer, đúng luồng thật — dùng để bắn nhiều đơn liên
 * tiếp rồi xem hạng thành viên tự nâng (xem TEST_SCENARIOS_GUIDE.md).
 *
 * Yêu cầu: stack backend đang chạy và driver-simulator (node driver-simulator/index.js)
 * ở SIM_URL. Token tài xế do simulator lấy qua /v1/auth/simulator-token nên
 * script này không cần mật khẩu.
 *
 * Chạy:
 *   node scripts/simulate-driver-deliveries.js --driver driver02@vector.test \
 *     --pickup 10.7769,106.7009 --deliveries 20 [--timeout-min 20]
 *
 * Mỗi chuyến: nhận offer, chờ dispatcher chốt ETA đã hứa (planned_eta_at),
 * rồi dịch chuyển tới từng điểm dừng và chuyển IN_PROGRESS -> ARRIVED -> SUCCESS.
 * Dừng khi đã giao đủ số điểm giao, hoặc hết thời gian.
 */

const SIM = process.env.SIM_URL || 'http://localhost:9091';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
}

const driverEmail = arg('driver', 'driver02@vector.test');
const [pickupLat, pickupLng] = arg('pickup', '10.7769,106.7009').split(',').map(Number);
const targetDeliveries = Number(arg('deliveries', '20'));
const timeoutMs = Number(arg('timeout-min', '20')) * 60_000;
/** Chờ sau khi nhận chuyến để dispatcher kịp chốt ETA (tính nền, cần GPS + router). */
const ETA_SETTLE_MS = Number(process.env.ETA_SETTLE_MS || 6000);
const TERMINAL = new Set(['SUCCESS', 'COMPLETED', 'FAILED', 'CANCELED']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(method, path, body) {
  const response = await fetch(`${SIM}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = text;
  }
  if (!response.ok) {
    throw new Error(`${method} ${path} -> HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
  return payload;
}

async function currentDriver() {
  const list = await call('GET', '/api/drivers');
  const drivers = Array.isArray(list) ? list : list.drivers || [];
  const driver = drivers.find((item) => item.email === driverEmail);
  if (!driver) throw new Error(`Simulator không có tài xế ${driverEmail}`);
  return driver;
}

async function teleport(driverId, lat, lng) {
  await call('POST', `/api/drivers/${driverId}/target`, { lat, lng });
  // Để location-service nhận fix mới trước khi dispatcher kiểm tra geofence.
  await sleep(1500);
}

async function setStopStatus(manifestId, stopId, driverId, status) {
  return call('POST', `/api/manifests/${manifestId}/stops/${stopId}/status`, { driverId, status });
}

/** Đưa một điểm dừng tới SUCCESS theo đúng thứ tự trạng thái dispatcher cho phép. */
async function completeStop(manifest, stop, driverId) {
  await teleport(driverId, stop.lat, stop.lng);
  const path = ['IN_PROGRESS', 'ARRIVED', 'COMPLETED'];
  const startIndex = Math.max(0, path.indexOf(stop.status) + 1);
  for (const status of path.slice(startIndex)) {
    await setStopStatus(manifest.id, stop.id, driverId, status);
  }
}

async function main() {
  const startedAt = Date.now();
  let driver = await currentDriver();
  const driverId = driver.driverId;
  console.log(`Tài xế ${driverEmail} (${driverId}) — mục tiêu ${targetDeliveries} điểm giao.`);

  await teleport(driverId, pickupLat, pickupLng);
  if (driver.status !== 'AVAILABLE' && !driver.activeManifest) {
    await call('POST', `/api/drivers/${driverId}/status`, { status: 'AVAILABLE' });
    console.log('Đã bật AVAILABLE.');
  }

  let delivered = 0;
  const acceptedManifests = new Set();
  /** Offer đã hết hiệu lực (409) — không thử lại cùng một id. */
  const skippedOffers = new Set();
  while (delivered < targetDeliveries) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`Hết thời gian: mới giao ${delivered}/${targetDeliveries}.`);
    }
    driver = await currentDriver();
    const manifest = driver.activeManifest;

    if (driver.addonOffer?.id && !skippedOffers.has(driver.addonOffer.id)) {
      try {
        await call('POST', `/api/addon-offers/${driver.addonOffer.id}/accept`, { driverId });
        console.log(`Nhận offer chèn thêm ${driver.addonOffer.id}.`);
        await sleep(ETA_SETTLE_MS);
      } catch (error) {
        // Nhiều đơn dồn tới cùng lúc: dispatcher thay offer cũ bằng offer mới
        // (409 "Lộ trình đã thay đổi") hoặc offer đã hết hạn — bỏ qua, chờ offer kế.
        skippedOffers.add(driver.addonOffer.id);
        console.log(`  (bỏ qua offer ${driver.addonOffer.id}: ${error.message.slice(0, 120)})`);
      }
      continue;
    }

    if (!manifest || !['OFFERED', 'ASSIGNED', 'IN_PROGRESS'].includes(manifest.status)) {
      await sleep(3000);
      continue;
    }

    if (manifest.status === 'OFFERED') {
      if (skippedOffers.has(manifest.id)) {
        await sleep(3000);
        continue;
      }
      try {
        await call('POST', `/api/manifests/${manifest.id}/accept`, { driverId });
        acceptedManifests.add(manifest.id);
        console.log(`Nhận chuyến ${manifest.manifestCode} (${(manifest.stops || []).length} điểm dừng).`);
        await sleep(ETA_SETTLE_MS);
      } catch (error) {
        skippedOffers.add(manifest.id);
        console.log(`  (bỏ qua chuyến ${manifest.manifestCode}: ${error.message.slice(0, 120)})`);
      }
      continue;
    }

    const nextStop = [...(manifest.stops || [])]
      .filter((stop) => !TERMINAL.has(stop.status))
      .sort((left, right) => left.sequenceOrder - right.sequenceOrder)[0];
    if (!nextStop) {
      await sleep(2000);
      continue;
    }

    await completeStop(manifest, nextStop, driverId);
    if (nextStop.stopType === 'DELIVERY') {
      delivered += 1;
      console.log(`  ✓ Giao ${nextStop.orderCode || nextStop.orderId} (${delivered}/${targetDeliveries})`);
    } else {
      console.log(`  ✓ ${nextStop.stopType} ${nextStop.orderCode || nextStop.orderId}`);
    }
  }

  console.log(`Xong: ${delivered} điểm giao, ${acceptedManifests.size} chuyến, ${Math.round((Date.now() - startedAt) / 1000)}s.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
