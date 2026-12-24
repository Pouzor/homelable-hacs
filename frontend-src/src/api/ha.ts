/**
 * HA WebSocket API adapter.
 *
 * Mirrors the export shape of the original `client.ts` (axios-based) so call
 * sites in components/stores keep working unchanged.
 *
 * REST/CRUD calls that don't have an HA equivalent are stubbed to throw a
 * clear error — these features need WS commands added to the integration.
 */
import { wsCall, wsSubscribe, getHass } from '@/lib/hass'

// ─── Wire types ──────────────────────────────────────────────────────────────

interface CanvasPayload {
  nodes: object[]
  edges: object[]
  viewport: object
  custom_style?: object | null
  design_id?: string | null
}

import type { CanvasPayload as LoadedCanvas } from '@/utils/canvasPayload'

// Mimic an axios response so callers using `.data` keep working.
function toAxiosLike<T>(data: T): { data: T } {
  return { data }
}

function notImplemented(name: string): never {
  throw new Error(
    `[homelable-hacs] ${name} is not yet implemented in the HA build. ` +
      `Add a corresponding WS command to custom_components/homelable/websocket.py.`
  )
}

// ─── Canvas ──────────────────────────────────────────────────────────────────

export const canvasApi = {
  load: async (design_id?: string) => {
    // Typed as what `hydrateCanvasPayload` reads, so the theme and floor plan
    // riding on the viewport stay typed all the way through.
    const canvas = await wsCall<LoadedCanvas>('homelable/get_canvas', {
      design_id: design_id ?? null,
    })
    return toAxiosLike(canvas)
  },
  save: async (payload: CanvasPayload) => {
    // design_id travels as a top-level WS param; the canvas blob itself stays
    // free of it so stored shapes match the standalone serializer.
    const { design_id = null, ...canvas } = payload
    const result = await wsCall<{ ok: boolean }>('homelable/save_canvas', {
      canvas,
      design_id,
    })
    return toAxiosLike(result)
  },
}

// ─── Designs (multiple canvases) ─────────────────────────────────────────────

import type { Design, PendingDevice } from '@/types'

export const designsApi = {
  list: async () => {
    const result = await wsCall<{ designs: Design[] }>('homelable/designs/list')
    return toAxiosLike(result.designs)
  },
  create: async (data: { name: string; icon?: string; design_type?: string }) => {
    const result = await wsCall<Design>('homelable/designs/create', data)
    return toAxiosLike(result)
  },
  copy: async (sourceId: string, data: { name: string; icon?: string }) => {
    const result = await wsCall<Design>('homelable/designs/copy', {
      source_id: sourceId,
      ...data,
    })
    return toAxiosLike(result)
  },
  update: async (id: string, data: { name?: string; icon?: string }) => {
    const result = await wsCall<Design>('homelable/designs/update', {
      design_id: id,
      ...data,
    })
    return toAxiosLike(result)
  },
  delete: async (id: string) => {
    const result = await wsCall<{ ok: boolean }>('homelable/designs/delete', {
      design_id: id,
    })
    return toAxiosLike(result)
  },
  /** Set the canvas list order; `ids` must name every design once. */
  reorder: async (ids: string[]) => {
    const result = await wsCall<{ ok: boolean }>('homelable/designs/reorder', { ids })
    return toAxiosLike(result)
  },
}

// ─── Racks (rack canvas designs) ─────────────────────────────────────────────

import type { ApiInventoryItem, ApiRackState, RackSavePayload } from '@/utils/rackSerializer'

export const racksApi = {
  load: async (designId: string) => {
    const result = await wsCall<ApiRackState>('homelable/racks/get', { design_id: designId })
    return toAxiosLike(result)
  },
  save: async (payload: RackSavePayload) => {
    const result = await wsCall<{ saved: boolean }>('homelable/racks/save', { ...payload })
    return toAxiosLike(result)
  },
  inventory: async (designId: string) => {
    const result = await wsCall<{ items: ApiInventoryItem[] }>('homelable/racks/inventory', {
      design_id: designId,
    })
    return toAxiosLike(result)
  },
}

// ─── Media (floor-plan images) ────────────────────────────────────────────────

export const mediaApi = {
  /**
   * Upload an image over HTTP (multipart) — too large for the 4 MB WS frame
   * limit. Authenticated with the HA access token; returns the served URL
   * (e.g. /homelable_media/<uuid>.png).
   */
  upload: async (file: File): Promise<{ url: string; filename: string }> => {
    const hass = getHass()
    const token = hass.auth?.accessToken ?? hass.auth?.data?.access_token
    const form = new FormData()
    form.append('file', file)
    const res = await fetch('/api/homelable/media/upload', {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    })
    if (!res.ok) {
      // HA views answer a refusal as `{message}`. Carried in the axios error
      // shape so the document editor can name the limit that was hit.
      const body = (await res.json().catch(() => null)) as { message?: string } | null
      const error = new Error(`media upload failed: ${res.status}`) as Error & {
        response?: { status: number; data: { detail?: string } }
      }
      error.response = { status: res.status, data: { detail: body?.message } }
      throw error
    }
    return res.json()
  },
  delete: async (filename: string): Promise<void> => {
    await wsCall('homelable/media/delete', { filename })
  },
}

// ─── Scan ────────────────────────────────────────────────────────────────────

export interface DeepScanConfig {
  http_ranges: string[]
  http_probe_enabled: boolean
  verify_tls: boolean
}

/** A row of `homelable_scan_runs` — what `scan/runs` and `scan/run` return. */
export interface ScanRunSummary {
  id: string
  status: 'running' | 'done' | 'cancelled' | 'error'
  kind?: string
  ranges: string[]
  devices_found: number
  started_at: string
  finished_at: string | null
  error: string | null
}

// A device bulk-approve refused to place because an equivalent node already
// exists on the target design (same ip/mac/ieee). `existing_node_id` points at
// the node already there so the UI can link to it.
export interface SkippedDevice {
  device_id: string
  label: string
  match: 'ip' | 'mac' | 'ieee'
  value: string
  existing_node_id: string | null
}

// Conflict body returned by single approve when a same-design duplicate exists.
export interface DuplicateNodeConflict {
  duplicate: true
  existing_node_id: string
  existing_label: string | null
  match: 'ip' | 'mac' | 'ieee'
  value: string
}

/** The inventory row fields a client may write (`scan/update_pending`). */
export type PendingDeviceEdit = Partial<Pick<PendingDevice,
  | 'ip' | 'mac' | 'hostname' | 'os' | 'label' | 'type' | 'suggested_type'
  | 'friendly_name' | 'device_subtype' | 'model' | 'vendor' | 'services'
  | 'properties' | 'notes' | 'cpu_count' | 'cpu_model' | 'ram_gb' | 'disk_gb'
  | 'show_hardware' | 'check_method' | 'check_target'
>>

/** A device edit as the WS API spells it: the curated `type` travels as
 *  `node_type`, because `type` is the command name on the HA socket. */
function toDeviceWire<T extends PendingDeviceEdit>(data: T): Record<string, unknown> {
  const { type, ...rest } = data
  return type === undefined ? rest : { ...rest, node_type: type }
}

export const scanApi = {
  /** Start a scan. Optional deep-scan options are a per-scan override (extra
   *  port ranges + HTTP probe); they are not persisted. */
  trigger: async (deepScan?: Partial<DeepScanConfig>) => {
    const result = await wsCall<{
      run_id: string
      status: string
      devices_found: number
      new_devices: number
    }>('homelable/scan/start', deepScan ?? {})
    return toAxiosLike(result)
  },
  pending: async () => {
    const result = await wsCall<{ devices: PendingDevice[] }>(
      'homelable/scan/pending',
      { status: 'pending' }
    )
    return toAxiosLike(result.devices)
  },
  hidden: async () => {
    const result = await wsCall<{ devices: PendingDevice[] }>(
      'homelable/scan/pending',
      { status: 'hidden' }
    )
    return toAxiosLike(result.devices)
  },
  approve: async (id: string, nodeData: object, designId?: string | null) => {
    // Success either places the node OR (same-design duplicate) returns a
    // `duplicate` conflict so the caller can ask the user. `node`/`node_id` are
    // absent in the duplicate case.
    const result = await wsCall<{
      node?: { id: string; type: string; data: object; device_id?: string | null }
      node_id?: string
      edges?: Array<{
        id: string
        source: string
        target: string
        type?: string
        sourceHandle?: string | null
        targetHandle?: string | null
      }>
      edges_created?: number
      duplicate?: DuplicateNodeConflict
    }>('homelable/scan/approve', { device_id: id, overrides: nodeData, design_id: designId ?? null })
    return toAxiosLike(result)
  },
  hide: async (id: string) => {
    const result = await wsCall<{ ok: boolean }>('homelable/scan/hide', {
      device_id: id,
    })
    return toAxiosLike(result)
  },
  /**
   * Cancel the running scan. The integration runs one scan at a time, so the
   * run id the history modal passes (the standalone's signature) is not sent.
   */
  stop: async (_runId?: string) => {
    const result = await wsCall<{ cancelled: boolean }>(
      'homelable/scan/cancel'
    )
    return toAxiosLike(result)
  },
  ignore: async (id: string) => {
    const result = await wsCall<{ ok: boolean }>('homelable/scan/ignore', {
      device_id: id,
    })
    return toAxiosLike(result)
  },
  /** Drop an inventory row for good — the rack canvas discarding a placeholder
   *  it created. Same WS command as `ignore`. */
  deletePending: async (id: string) => {
    const result = await wsCall<{ ok: boolean }>('homelable/scan/ignore', {
      device_id: id,
    })
    return toAxiosLike(result)
  },
  /** Add an inventory entry by hand, for hardware no scan can discover. May
   *  carry the curated facts the edit modal shows; a host already known by ip
   *  or mac is filled in rather than split into a second row. */
  createPending: async (data: {
    hostname: string
    ip?: string | null
    mac?: string | null
    suggested_type?: string | null
    /** "manual" (default) or "rack" for gear created from a rack canvas. */
    discovery_source?: 'manual' | 'rack'
  } & PendingDeviceEdit) => {
    const result = await wsCall<{ id: string; hostname: string | null }>(
      'homelable/scan/add_pending',
      toDeviceWire(data)
    )
    return toAxiosLike(result)
  },
  /**
   * Edit an inventory row. Partial: only the keys sent are applied, so a caller
   * touching one field never clears the rest. Lifecycle (`status`) and
   * discovery bookkeeping are not editable — approve / hide own those.
   */
  updatePending: async (id: string, data: PendingDeviceEdit) => {
    const result = await wsCall<PendingDevice>('homelable/scan/update_pending', {
      device_id: id,
      ...toDeviceWire(data),
    })
    return toAxiosLike(result)
  },
  /** Copy an inventory row into a new pending one: specs, properties and front
   *  panel carried, addresses and services left behind. */
  duplicatePending: async (id: string) => {
    const result = await wsCall<PendingDevice>('homelable/scan/duplicate', { device_id: id })
    return toAxiosLike(result)
  },
  restore: async (id: string) => {
    const result = await wsCall<{ ok: boolean }>('homelable/scan/restore', {
      device_id: id,
    })
    return toAxiosLike(result)
  },
  bulkApprove: async (ids: string[], overrides: object = {}, designId?: string | null) => {
    const result = await wsCall<{
      approved: number
      nodes: object[]
      device_ids: string[]
      node_ids: string[]
      edges: Array<{
        id: string
        source: string
        target: string
        type?: string
        sourceHandle?: string | null
        targetHandle?: string | null
      }>
      edges_created: number
      skipped: string[]
      skipped_devices: SkippedDevice[]
      not_found: string[]
    }>('homelable/scan/approve_batch', { device_ids: ids, overrides, design_id: designId ?? null })
    return toAxiosLike(result)
  },
  bulkHide: async (ids: string[]) => {
    const result = await wsCall<{ hidden: number }>(
      'homelable/scan/hide_batch',
      { device_ids: ids }
    )
    return toAxiosLike(result)
  },
  bulkRestore: async (ids: string[]) => {
    const result = await wsCall<{ restored: number }>(
      'homelable/scan/restore_batch',
      { device_ids: ids }
    )
    return toAxiosLike(result)
  },
  pendingBySource: async (source: 'scan' | 'zigbee' | 'zwave') => {
    const result = await wsCall<{ devices: object[] }>(
      'homelable/scan/pending',
      { status: 'pending', source }
    )
    return toAxiosLike(result.devices)
  },
  runs: async () => {
    const result = await wsCall<{ runs: ScanRunSummary[] }>('homelable/scan/runs')
    return toAxiosLike(result.runs)
  },
  /** One run — polled by the caller waiting on a device scan it started. */
  run: async (runId: string) => {
    const result = await wsCall<{ run: ScanRunSummary }>('homelable/scan/run', {
      run_id: runId,
    })
    return toAxiosLike(result.run)
  },
  /**
   * Deep-scan one inventory device over `ports` (every TCP port by default),
   * then re-fingerprint it. Answers "this device predates the scanner knowing
   * that service" (homelable #350). Shares the scan slot: `already_running`
   * while any scan is. Stop it with `stop()`, poll it with `run()`.
   */
  rescanDevice: async (id: string, opts: { ports?: string } = {}) => {
    const result = await wsCall<{ run_id: string; status: 'running' | 'already_running' }>(
      'homelable/scan/rescan',
      { device_id: id, ...opts }
    )
    return toAxiosLike(result)
  },
  clearPending: async () => {
    const result = await wsCall<{ removed: number }>('homelable/scan/clear')
    return toAxiosLike(result)
  },
  getConfig: async () => {
    const result = await wsCall<{ ranges: string[] }>('homelable/scan/get_config')
    return toAxiosLike(result)
  },
}

// ─── Zigbee (Zigbee2MQTT / ZHA) ─────────────────────────────────────────────

import type {
  ZigbeeGateway,
  ZigbeeNetworkmap,
  ZigbeeImportResult,
  ZigbeeSource,
} from '@/components/zigbee/types'

/** Per-call override of the gateway set in the integration options. Omit it to
 *  use that setting — which is what the panel does. */
type BackendArg = ZigbeeSource | undefined

// The WS command schema rejects an explicit `backend: null`, so omit the key
// entirely rather than sending an empty one.
const backendArgs = (backend: BackendArg) => (backend ? { backend } : {})

export const zigbeeApi = {
  /** The configured Zigbee gateway and what an import would actually use. */
  gateway: async () => {
    const result = await wsCall<ZigbeeGateway>('homelable/zigbee/gateway')
    return toAxiosLike(result)
  },
  /** Fetch the Zigbee mesh. May reject with WS error `zha_not_configured`,
   *  `mqtt_not_configured`, `timeout`, or `bad_response`. */
  fetchDevices: async (backend?: BackendArg) => {
    const result = await wsCall<ZigbeeNetworkmap>(
      'homelable/zigbee/devices',
      backendArgs(backend)
    )
    return toAxiosLike(result)
  },
  /** Kick off a background Zigbee import (fetch mesh + push all discovered
   *  devices into the pending store). Returns a running scan run;
   *  progress/completion is polled via Scan History. */
  startImport: async (backend?: BackendArg) => {
    const result = await wsCall<ZigbeeImportResult>(
      'homelable/zigbee/import',
      backendArgs(backend)
    )
    return toAxiosLike(result)
  },
}

// ─── Z-Wave JS UI ───────────────────────────────────────────────────────────

import type { ZwaveNetwork, ZwaveImportResult } from '@/components/zwave/types'

export const zwaveApi = {
  /** Fetch the Z-Wave node list. May reject with WS error `mqtt_not_configured`,
   *  `timeout`, or `bad_response`. */
  fetchDevices: async () => {
    const result = await wsCall<ZwaveNetwork>('homelable/zwave/devices')
    return toAxiosLike(result)
  },
  /** Kick off a background Z-Wave import (fetch node list + push all discovered
   *  devices into the pending store). Returns a running scan run;
   *  progress/completion is polled via Scan History. */
  startImport: async () => {
    const result = await wsCall<ZwaveImportResult>('homelable/zwave/import')
    return toAxiosLike(result)
  },
}

// ─── Proxmox VE ─────────────────────────────────────────────────────────────

import type {
  ProxmoxEdge,
  ProxmoxNode,
} from '@/components/proxmox/types'

/** Connection params. A blank token falls back to the token stored in the HA
 *  integration options — the panel never has to hold the secret. */
export interface ProxmoxConnection {
  host: string
  port: number
  token_id?: string
  token_secret?: string
  verify_tls: boolean
}

export interface ProxmoxImportNetworkResult {
  nodes: ProxmoxNode[]
  edges: ProxmoxEdge[]
  cluster_pairs: [string, string][]
  device_count: number
  advisory: string | null
}

export interface ProxmoxConfig {
  host: string
  port: number
  verify_tls: boolean
  sync_enabled: boolean
  sync_interval: number
  token_configured: boolean
}

export const proxmoxApi = {
  /** Non-secret config (host/port/tls/sync + whether a token is configured). */
  getConfig: async () => {
    const result = await wsCall<ProxmoxConfig>('homelable/proxmox/get_config')
    return toAxiosLike(result)
  },
  /** Reachability + auth probe. May reject with WS error `not_configured`. */
  testConnection: async (payload: ProxmoxConnection) => {
    const result = await wsCall<{ connected: boolean; message: string }>(
      'homelable/proxmox/test_connection',
      payload as unknown as Record<string, unknown>,
    )
    return toAxiosLike(result)
  },
  /** Fetch the inventory for a direct canvas drop (nodes + edges + clusters). */
  importNetwork: async (payload: ProxmoxConnection) => {
    const result = await wsCall<ProxmoxImportNetworkResult>(
      'homelable/proxmox/import',
      payload as unknown as Record<string, unknown>,
    )
    return toAxiosLike(result)
  },
  /** Kick off a background import into pending; poll Scan History for progress. */
  importToPending: async (payload: ProxmoxConnection) => {
    const result = await wsCall<{ run_id: string; status: string; devices_found: number }>(
      'homelable/proxmox/import_pending',
      payload as unknown as Record<string, unknown>,
    )
    return toAxiosLike(result)
  },
}

// ─── UniFi Network (homelable #433 / #554 / #611 / #623) ────────────────────

export interface UnifiImportModes {
  infrastructure: boolean
  known_clients: boolean
  active_clients: boolean
}

/** Connection params. Blank credentials fall back to the ones stored in the HA
 *  integration options — only ever for the stored controller. The API key wins
 *  over a login when both are sent. */
export interface UnifiConnection {
  host: string
  port: number
  site: string
  api_key?: string
  username?: string
  password?: string
  verify_tls: boolean
  modes: UnifiImportModes
}

export interface UnifiConfig {
  host: string
  port: number
  site: string
  verify_tls: boolean
  sync_enabled: boolean
  sync_interval: number
  credentials_configured: boolean
  api_key_configured: boolean
  modes: UnifiImportModes
}

export const unifiApi = {
  /** Non-secret config (+ whether credentials are stored). */
  getConfig: async () => {
    const result = await wsCall<UnifiConfig>('homelable/unifi/get_config')
    return toAxiosLike(result)
  },
  /** Login probe with a row count per selected source. May reject with
   *  `not_configured`. */
  testConnection: async (payload: UnifiConnection) => {
    const result = await wsCall<{ connected: boolean; message: string; counts: Record<string, number> }>(
      'homelable/unifi/test_connection',
      payload as unknown as Record<string, unknown>,
    )
    return toAxiosLike(result)
  },
  /** Kick off a background import into pending; progress shows in Scan History. */
  importToPending: async (payload: UnifiConnection) => {
    const result = await wsCall<{ run_id: string; status: string; devices_found: number }>(
      'homelable/unifi/import_pending',
      payload as unknown as Record<string, unknown>,
    )
    return toAxiosLike(result)
  },
}

// ─── Documents (documentation space, homelable #418 and follow-ups) ─────────

import type {
  Doc,
  DocBacklink,
  DocCoverage,
  DocRevision,
  DocSearchResult,
  DocumentSummary,
  ResolutionItem,
  UpdatePreview,
} from '@/documentation/types'

/** The HTTP status the standalone would have answered with, per WS error code. */
const DOC_ERROR_STATUS: Record<string, number> = {
  invalid: 400,
  unauthorized: 403,
  not_found: 404,
  conflict: 409,
}

/**
 * Call a `homelable/docs/*` command. A refusal is rethrown in the axios error
 * shape (`response.status`, `response.data.detail`) the ported documentation
 * store reads, so a stale update-from-device preview is still told apart by
 * its 409 and the server's reason still reaches the toast.
 */
async function docsCall<T>(type: string, extra: Record<string, unknown> = {}): Promise<{ data: T }> {
  try {
    return toAxiosLike(await wsCall<T>(`homelable/docs/${type}`, extra))
  } catch (error) {
    const { code, message } = (error ?? {}) as { code?: string; message?: string }
    const wrapped = new Error(message || `homelable/docs/${type} failed`) as Error & {
      response?: { status: number; data: { detail?: string } }
    }
    wrapped.response = { status: DOC_ERROR_STATUS[code ?? ''] ?? 500, data: { detail: message } }
    throw wrapped
  }
}

/** Decode the base64 zip the export command returns. */
function base64ToBlob(content: string, type: string): Blob {
  const binary = atob(content)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type })
}

export const documentsApi = {
  list: (params?: { kind?: string; parent_id?: string; device_id?: string; tag?: string }) =>
    docsCall<DocumentSummary[]>('list', { ...params }),
  get: (id: string) => docsCall<Doc>('get', { document_id: id }),
  create: (data: {
    title: string
    kind?: string
    icon?: string | null
    parent_id?: string | null
    device_id?: string | null
    node_id?: string | null
    design_id?: string | null
    template_id?: string | null
    body?: string
  }) => docsCall<Doc>('create', data),
  update: (
    id: string,
    data: {
      title?: string
      icon?: string | null
      body?: string
      parent_id?: string | null
      sort_order?: number
      starred?: boolean
      is_homepage?: boolean
      reviewed?: boolean
      resync_facts?: boolean
    },
  ) => docsCall<Doc>('update', { document_id: id, ...data }),
  delete: (id: string) => docsCall<{ deleted: boolean }>('delete', { document_id: id }),
  revisions: (id: string) => docsCall<DocRevision[]>('revisions', { document_id: id }),
  revision: (revisionId: string) =>
    docsCall<DocRevision & { body: string }>('revision', { revision_id: revisionId }),
  restore: (id: string, revisionId: string) =>
    docsCall<Doc>('restore', { document_id: id, revision_id: revisionId }),
  backlinks: (id: string) => docsCall<DocBacklink[]>('backlinks', { document_id: id }),
  regenerate: (id: string) => docsCall<Doc>('regenerate', { document_id: id }),
  updatePreview: (id: string, resolutions: ResolutionItem[] = []) =>
    docsCall<UpdatePreview>('update_preview', { document_id: id, resolutions }),
  updateFromDevice: (id: string, preview_id: string, resolutions: ResolutionItem[] = []) =>
    docsCall<Doc>('update_from_device', { document_id: id, preview_id, resolutions }),
  search: (q: string, limit = 25) => docsCall<DocSearchResult>('search', { q, limit }),
  block: (block: string, deviceId: string) =>
    docsCall<{ block: string; markdown: string }>('block', { block, device_id: deviceId }),
  coverage: () => docsCall<DocCoverage>('coverage'),
  /**
   * A zip of `.md` files mirroring the tree. Travels base64 over the WS (the
   * archive of a homelab's markdown is kilobytes) and is handed back as a Blob
   * with the server's filename in a `content-disposition`-shaped header, so the
   * ported download helper reads it unchanged.
   */
  export: async () => {
    const { data } = await docsCall<{ filename: string; content: string }>('export')
    return {
      data: base64ToBlob(data.content, 'application/zip'),
      headers: { 'content-disposition': `attachment; filename="${data.filename}"` } as Record<
        string,
        string
      >,
    }
  },
  scaffold: (data: { device_ids?: string[]; only_with_notes?: boolean }) =>
    docsCall<{ created: DocumentSummary[]; skipped: number }>('scaffold', data),
}

// ─── Settings (stubbed: HA owns config via options flow) ────────────────────

export const settingsApi = {
  get: async () =>
    toAxiosLike({ interval_seconds: 60 }),
  save: async (data: { interval_seconds: number }) =>
    toAxiosLike(data),
}

// ─── Nodes/Edges CRUD (handled inline via canvas save in HA build) ──────────

export const nodesApi = {
  create: async (_data: object) => notImplemented('nodesApi.create'),
  update: async (_id: string, _data: object) => notImplemented('nodesApi.update'),
  delete: async (_id: string) => notImplemented('nodesApi.delete'),
}

export const edgesApi = {
  create: async (_data: object) => notImplemented('edgesApi.create'),
  delete: async (_id: string) => notImplemented('edgesApi.delete'),
}

// ─── Auth (HA handles auth — these are no-ops) ──────────────────────────────

export const authApi = {
  // Typed like the standalone call so the (unused in HA) LoginPage compiles.
  login: async (_username: string, _password: string): Promise<{ data: { access_token: string } }> =>
    notImplemented('authApi.login (HA handles auth)'),
}

// ─── Status subscription ────────────────────────────────────────────────────

export interface StatusUpdate {
  [nodeId: string]: { status: string; response_time_ms: number | null }
}

/** Run one node's status check now (the panel's "Check now" button), with
 *  the check method saved on the node. The result is also pushed to every
 *  `subscribeStatus` listener, so callers don't need to apply it themselves.
 *  Rejects with `{ code: 'not_found' }` for a node the backend doesn't know
 *  yet (unsaved) or one that has no status check. */
export interface CheckNodeResult {
  status: string
  response_time_ms: number | null
  /** The method the backend ran — the saved one, not an unsaved edit. */
  check_method: string
}

export async function checkNodeStatus(nodeId: string): Promise<CheckNodeResult> {
  return wsCall<CheckNodeResult>('homelable/status/check', { node_id: nodeId })
}

export async function subscribeStatus(
  cb: (update: StatusUpdate) => void
): Promise<() => void> {
  return wsSubscribe<StatusUpdate>('homelable/status/subscribe', cb)
}

// ─── Per-service status subscription ────────────────────────────────────────

export interface ServiceStatusUpdate {
  node_id: string
  services: Array<{
    port?: number
    protocol?: string
    /** Per-service host override, part of the overlay key — several vhosts can
     *  share one port on one node. Null when the service has none. */
    host?: string | null
    status: 'online' | 'offline' | 'unknown'
  }>
  checked_at?: string
}

export async function subscribeServiceStatus(
  cb: (update: ServiceStatusUpdate) => void
): Promise<() => void> {
  return wsSubscribe<ServiceStatusUpdate>('homelable/service_status/subscribe', cb)
}

// ─── Scan event subscription (progressive scan) ─────────────────────────────

export type ScanEvent =
  | {
      event: 'device_discovered'
      run_id?: string
      device: {
        id?: string
        ip: string
        mac: string | null
        hostname: string | null
        discovery_source?: string | null
      }
    }
  | {
      event: 'device_enriched'
      run_id?: string
      device: {
        id?: string
        ip: string
        mac: string | null
        hostname: string | null
        os: string | null
        open_ports: Array<{ port: number; protocol: string; banner?: string }>
        services: object[]
        suggested_type: string | null
        discovery_source?: string | null
      }
    }
  | { event: 'scan_phase'; run_id?: string; phase: string }
  | { event: 'scan_finished'; run_id?: string; devices_found: number; cancelled?: boolean }
  | { event: 'scan_error'; run_id?: string; error: string }

export async function subscribeScan(
  cb: (event: ScanEvent) => void
): Promise<() => void> {
  return wsSubscribe<ScanEvent>('homelable/scan/subscribe', cb)
}

// Re-export base `api` shim for any direct references; calls here go nowhere.
export const api = {
  get: async (_url: string) =>
    notImplemented(`api.get(${_url}) — refactor to use specific *Api object`),
  post: async (_url: string) =>
    notImplemented(`api.post(${_url}) — refactor to use specific *Api object`),
  patch: async (_url: string) =>
    notImplemented(`api.patch(${_url}) — refactor to use specific *Api object`),
  delete: async (_url: string) =>
    notImplemented(`api.delete(${_url}) — refactor to use specific *Api object`),
}
