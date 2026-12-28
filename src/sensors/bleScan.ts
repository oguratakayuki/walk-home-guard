/**
 * 周りの Bluetooth の電波（アドバタイズ）を受け取る（#37、開発用）。
 *
 * Android アプリ（Capacitor）でだけ動く。Chrome の Web Bluetooth のスキャンは、フラグを入れないと使えないため、
 * プラグイン @capacitor-community/bluetooth-le を使う。
 *
 * 受け取ったデータは、画面に出すだけで、保存も送信もしない。
 * Android の権限（BLUETOOTH_SCAN など）は、プラグインの AndroidManifest.xml が足す。
 * neverForLocation は付けない。付けると、一部の機器がスキャンの結果から消えるため（プラグインの説明）。
 */
import { BleClient, ScanMode, type ScanResult } from '@capacitor-community/bluetooth-le'
import { Capacitor } from '@capacitor/core'
import { type AdvertSnapshot, toFields } from '../core/bleAdvert.ts'

/** この端末でスキャンできるか。できなければ理由を返す */
export function bleAvailability(): 'ok' | string {
  return Capacitor.isNativePlatform() ? 'ok' : 'Android アプリ（APK）でだけ使えます。ブラウザでは、スキャンを使えません'
}

/** DataView を、バイトの並びにする。Ruby の str.bytes */
function bytesOf(view: DataView): number[] {
  return Array.from({ length: view.byteLength }, (_, i) => view.getUint8(i))
}

/** Record<string, DataView> を Record<string, number[]> にする。Ruby の hash.transform_values */
function toBytes(data: Record<string, DataView> | undefined): Record<string, number[]> {
  return Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [k, bytesOf(v)]))
}

/** プラグインの結果を、core の形にする */
export function toSnapshot(result: ScanResult, t: number): { deviceId: string; snapshot: AdvertSnapshot } {
  return {
    deviceId: result.device.deviceId,
    snapshot: {
      t,
      name: result.localName ?? result.device.name ?? null,
      rssi: result.rssi ?? 0,
      fields: toFields(toBytes(result.manufacturerData), toBytes(result.serviceData)),
    },
  }
}

/**
 * スキャンを始める。届くたびに onResult が呼ばれる。止めるには stopBleScan を呼ぶ。
 * allowDuplicates：同じ機器から何度届いても渡す（状態が変わるのを見たいため。既定では2回目から捨てられる）
 * scanMode：いちばんよく聞く設定にする。既定（BALANCED）では、70秒あまりで7回しか届かなかった（2026-12-28 の実機）。
 *   電池を多く使うので、画面を開いている間だけ使う（Android も、アプリが裏に回ると LOW_POWER に落とす）
 */
export async function startBleScan(onResult: (deviceId: string, snapshot: AdvertSnapshot) => void): Promise<void> {
  await BleClient.initialize()
  await BleClient.requestLEScan({ allowDuplicates: true, scanMode: ScanMode.SCAN_MODE_LOW_LATENCY }, (result) => {
    const { deviceId, snapshot } = toSnapshot(result, Date.now())
    onResult(deviceId, snapshot)
  })
}

export async function stopBleScan(): Promise<void> {
  await BleClient.stopLEScan()
}
