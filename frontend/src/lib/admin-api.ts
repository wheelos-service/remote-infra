import { z } from 'zod'
import { teleopConfig } from './teleop-config'
import { vehicleSetupDefaultsSchema, type VehicleSetupDefaults } from './vehicle-bootstrap'

export const managedRole = z.enum(['org_admin', 'viewer', 'remote_operator'])
export const managedScope = z.enum(['none', 'all', 'selected'])
export const adminContextSchema = z.object({
  mode: z.literal('managed'),
  organizations: z.array(z.object({ org_id: z.string().min(1), name: z.string() })),
  platform_admin: z.boolean(),
  manual_provisioning: z.boolean().default(true),
  onboarding_enabled: z.boolean().default(false),
})
const personSchema = z.object({
  user_id: z.string(), name: z.string(), subject: z.string(), status: z.string(),
  role: z.string().nullable().optional(), scope: z.string().nullable().optional(),
  vehicle_ids: z.array(z.string()).nullable().optional(),
})
const vehicleSchema = z.object({
  vehicle_id: z.string(), name: z.string(), status: z.string(), subject: z.string(),
})
export const assignmentSchema = z.object({
  user_id: z.string().min(1), role: managedRole, scope: managedScope, vehicle_ids: z.array(z.string().min(1)),
}).refine(value => value.scope !== 'selected' || value.vehicle_ids.length > 0, '请选择至少一辆车辆')
  .refine(value => value.scope !== 'none' || value.vehicle_ids.length === 0, '无操作权限范围不能包含车辆')
  .refine(value => value.role !== 'org_admin' || value.scope === 'all', '组织管理员必须使用 all 范围')
export type AdminContext = z.infer<typeof adminContextSchema>
export type ManagedPerson = z.infer<typeof personSchema>
export type ManagedVehicle = z.infer<typeof vehicleSchema>
export type Assignment = z.infer<typeof assignmentSchema>

const onboardingName = z.string().trim().min(1, '请输入名称').max(200)
export const onboardingInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('person'), name: onboardingName, email: z.string().trim().email('请输入有效邮箱').optional(),
    role: managedRole, scope: managedScope, vehicle_ids: z.array(z.string().min(1)),
  }),
  z.object({
    kind: z.literal('vehicle'), name: onboardingName,
    vehicle_id: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, '车辆 ID 格式无效').optional(),
    vehicle_number: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{0,23}$/, '车辆编号须为 1–24 位字母、数字、点、横线或下划线').optional(),
  }),
]).superRefine((value, ctx) => {
  if (value.kind === 'vehicle') {
    if (Boolean(value.vehicle_id) === Boolean(value.vehicle_number)) ctx.addIssue({ code: 'custom', message: '请填写车辆编号，不要同时指定完整 ID' })
    return
  }
  if (!value.email && (value.name.length < 2 || value.name.length > 64 || !/^[A-Za-z][A-Za-z0-9]*([-_][A-Za-z0-9]+)*$/.test(value.name))) {
    ctx.addIssue({ code: 'custom', message: '用户名须为 2–64 位，以字母开头，可包含字母、数字及单个横线或下划线' })
  }
  if (value.scope === 'selected' && !value.vehicle_ids.length) ctx.addIssue({ code: 'custom', message: '请选择至少一辆车辆' })
  if (value.scope === 'none' && value.vehicle_ids.length) ctx.addIssue({ code: 'custom', message: '无操作权限范围不能包含车辆' })
  if (value.role === 'org_admin' && value.scope !== 'all') ctx.addIssue({ code: 'custom', message: '组织管理员必须使用 all 范围' })
})
export type OnboardingInput = z.infer<typeof onboardingInputSchema>
export const onboardingOperationSchema = z.object({
  id: z.string().min(1), kind: z.enum(['person', 'vehicle']), name: z.string(),
  email: z.string().optional(), vehicle_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/).optional(), status: z.string().min(1),
  stage: z.string(), error_code: z.string().nullable().optional(), user_id: z.string().optional(),
  created_at: z.string(), device_enrollment: z.boolean().default(false),
})
export type OnboardingOperation = z.infer<typeof onboardingOperationSchema>
export const installationTicketSchema = z.object({ token: z.string().min(1), expires_at: z.string().min(1) })
export type InstallationTicket = z.infer<typeof installationTicketSchema>

export const enrollmentUserCodeSchema = z.string().trim().transform(value => value.replace(/-/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-HJ-NP-Z2-9]{8}$/, '请输入 8 位机器码（不含 I、O、0、1，可带横线）'))
export const deviceEnrollmentSchema = z.object({
  id: z.string().min(1),
  fingerprint: z.string().min(1), status: z.string().min(1), created_at: z.string(), expires_at: z.string(),
  recovery: z.boolean(), vehicle_id: z.string().optional(),
  error_code: z.string().nullable().optional(), operation_id: z.string().optional(),
}).refine(value => !value.recovery || Boolean(value.vehicle_id), '恢复申请缺少已有车辆绑定')
export type DeviceEnrollment = z.infer<typeof deviceEnrollmentSchema>
export const deviceEnrollmentApprovalSchema = z.object({
  name: onboardingName.refine(value => !/[\x00-\x1f\x7f]/.test(value) && new TextEncoder().encode(value).length <= 200,
    '车辆名称包含控制字符或过长'),
  vehicle_number: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_.-]{0,23}$/, '车辆编号须为 1–24 位字母、数字、点、横线或下划线').optional(),
})
export type DeviceEnrollmentApproval = z.infer<typeof deviceEnrollmentApprovalSchema>
export const deviceEnrollmentConfirmationSchema = z.object({
  expected_fingerprint: z.string().regex(/^SHA256:[0-9a-f]{64}$/, '请核对完整公钥指纹'),
})

export function onboardingNeedsPolling(operation: OnboardingOperation): boolean {
  return !['completed', 'failed'].includes(operation.status)
}

export function registrationLinkAvailable(operation: OnboardingOperation): boolean {
  return operation.kind === 'person' && !operation.email && operation.stage === 'registration'
    && ['awaiting_registration', 'running', 'pending'].includes(operation.status)
}

export function onboardingStatusLabel(status: string): string {
  return ({
    pending: '等待处理（尚未完成）', processing: '正在处理（尚未完成）', running: '正在处理（尚未完成）',
    awaiting_install: '等待车辆安装（尚未接入）', completed: '接入流程已完成',
    awaiting_registration: '等待用户完成注册',
    failed: '接入失败，可手动重试',
  } as Record<string, string>)[status] ?? '等待后端确认（未知状态，尚未完成）'
}

export class AdminApiError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string, readonly requestId?: string) {
    super(message)
    this.name = 'AdminApiError'
  }
}

export function adminErrorMessage(error: unknown): string {
  if (!(error instanceof AdminApiError)) return '管理请求失败，请重试。'
  return `${error.message}${error.code ? ` (${error.code})` : ''}${error.requestId ? ` · request_id: ${error.requestId}` : ''}`
}

async function request(path: string, token: string, body?: unknown, signal?: AbortSignal, area: 'admin' | 'auth' = 'admin', method = body === undefined ? 'GET' : 'POST'): Promise<unknown> {
  if (!token) throw new AdminApiError('请先登录管理员账号。', 401)
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) controller.abort()
  const timeout = setTimeout(cancel, 8000)
  try {
    const response = await fetch(`${teleopConfig.gatewayUrl.replace(/\/$/, '')}/api/${area}${path}`, {
      method,
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store', signal: controller.signal,
    })
    const text = await response.text()
    let data: unknown
    try { data = text ? JSON.parse(text) : undefined } catch { /* Plain-text Gateway errors are supported. */ }
    if (!response.ok) {
      const detail = z.object({ error: z.string().optional(), code: z.string().optional(), request_id: z.string().optional() }).safeParse(data)
      const code = detail.success ? detail.data.code : undefined
      const message = code === 'MANAGED_DRAIN_REQUIRED'
        ? '未保存：当前部署要求管理维护模式，且视频/驾驶会话与已签发令牌的 TTL 必须排空。请联系运维完成维护准备后手动重试；不会自动生效。'
        : code === 'MANAGED_LAST_ADMIN' ? '必须保留至少一位组织管理员。'
        : code === 'MANAGED_SELF_ASSIGNMENT' ? '不能移除自己或修改自己的权限。'
        : response.status === 401 ? '登录已失效，请退出后重新登录。'
          : response.status === 403 ? '当前账号没有此组织的管理权限。'
            : (detail.success ? detail.data.error : text.trim()) || `管理请求失败 (${response.status})`
      throw new AdminApiError(message, response.status, code, (detail.success ? detail.data.request_id : undefined) || response.headers.get('X-Request-ID') || undefined)
    }
    if (body === undefined && data === undefined) throw new AdminApiError('管理服务返回了无效 JSON。', response.status, undefined, response.headers.get('X-Request-ID') || undefined)
    return data
  } catch (error) {
    if (error instanceof AdminApiError) throw error
    throw new AdminApiError(controller.signal.aborted
      ? '管理请求超时或已取消；提交结果未知，请刷新列表确认后再重试。'
      : '无法连接管理服务；提交结果未知，请刷新列表确认后再重试。')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}

function parse<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (!result.success) throw new AdminApiError('管理服务响应格式不符，请联系平台管理员。')
  return result.data
}
const orgPath = (orgId: string) => `/organizations/${encodeURIComponent(orgId)}`
const enrollmentPath = (orgId: string) => `${orgPath(orgId)}/device-enrollments`
export async function fetchVehicleSetupDefaults(orgId: string, token: string, signal?: AbortSignal): Promise<VehicleSetupDefaults> {
  return parse(vehicleSetupDefaultsSchema, await request(`${enrollmentPath(orgId)}/setup`, token, undefined, signal))
}
export async function lookupDeviceEnrollment(orgId: string, token: string, userCode: string, signal?: AbortSignal): Promise<DeviceEnrollment> {
  const code = enrollmentUserCodeSchema.safeParse(userCode)
  if (!code.success) throw new AdminApiError(code.error.issues[0]?.message || '请检查机器码。')
  return parse(deviceEnrollmentSchema, await request(`${enrollmentPath(orgId)}/lookup`, token, { user_code: code.data }, signal))
}
export async function approveDeviceEnrollment(orgId: string, token: string, enrollment: DeviceEnrollment, input?: DeviceEnrollmentApproval, signal?: AbortSignal): Promise<DeviceEnrollment> {
  const confirmation = deviceEnrollmentConfirmationSchema.safeParse({ expected_fingerprint: enrollment.fingerprint })
  if (!confirmation.success) throw new AdminApiError('请核对完整公钥指纹。')
  let body: unknown = confirmation.data
  if (!enrollment.recovery) {
    const parsed = deviceEnrollmentApprovalSchema.safeParse(input)
    if (!parsed.success) throw new AdminApiError(parsed.error.issues[0]?.message || '请检查车辆信息。')
    body = { ...parsed.data, ...confirmation.data }
  }
  return parse(deviceEnrollmentSchema, await request(`${enrollmentPath(orgId)}/${encodeURIComponent(enrollment.id)}/approve`, token, body, signal))
}
export async function denyDeviceEnrollment(orgId: string, token: string, enrollmentId: string, signal?: AbortSignal): Promise<DeviceEnrollment> {
  return parse(deviceEnrollmentSchema, await request(`${enrollmentPath(orgId)}/${encodeURIComponent(enrollmentId)}/deny`, token, {}, signal))
}
export async function fetchAdminContext(token: string, signal?: AbortSignal): Promise<AdminContext> {
  return parse(adminContextSchema, await request('/context', token, undefined, signal))
}
export async function fetchAdminPeople(orgId: string, token: string, signal?: AbortSignal): Promise<ManagedPerson[]> {
  return parse(z.array(personSchema), await request(`${orgPath(orgId)}/people`, token, undefined, signal))
}
export async function fetchAdminVehicles(orgId: string, token: string, signal?: AbortSignal): Promise<ManagedVehicle[]> {
  return parse(z.array(vehicleSchema), await request(`${orgPath(orgId)}/vehicles`, token, undefined, signal))
}
export async function createAdminPerson(orgId: string, token: string, input: { name: string; subject: string }): Promise<void> {
  const body = z.object({ name: z.string().trim().min(1), subject: z.string().trim().min(1) }).parse(input)
  await request(`${orgPath(orgId)}/people`, token, body)
}
export async function addExistingMember(orgId: string, token: string, subject: string): Promise<void> {
  const body = z.object({ subject: z.string().trim().min(1).max(512) }).parse({ subject })
  await request(`${orgPath(orgId)}/members`, token, body)
}
export async function createAdminVehicle(orgId: string, token: string, input: { vehicle_id: string; name: string; subject: string }): Promise<void> {
  const body = z.object({ vehicle_id: z.string().trim().min(1), name: z.string().trim().min(1), subject: z.string().trim().min(1) }).parse(input)
  await request(`${orgPath(orgId)}/vehicles`, token, body)
}
export async function saveAdminAssignment(orgId: string, token: string, input: Assignment): Promise<void> {
  const body = assignmentSchema.parse(input)
  await request(`${orgPath(orgId)}/assignments`, token, { ...body, vehicle_ids: body.scope === 'all' ? [] : body.vehicle_ids })
}
const onboardingPath = (orgId: string) => `${orgPath(orgId)}/onboarding`
export const registrationLinkSchema = z.object({ url: z.string().url(), expires_at: z.string().datetime() })
export type RegistrationLink = z.infer<typeof registrationLinkSchema>
export async function fetchRegistrationLink(orgId: string, token: string, operationId: string, signal?: AbortSignal): Promise<RegistrationLink> {
  return parse(registrationLinkSchema, await request(`${onboardingPath(orgId)}/${encodeURIComponent(operationId)}/registration-link`, token, {}, signal))
}
export async function createOnboarding(orgId: string, token: string, input: OnboardingInput, idempotencyKey: string, signal?: AbortSignal): Promise<OnboardingOperation> {
  const parsed = onboardingInputSchema.safeParse(input)
  if (!parsed.success) throw new AdminApiError(parsed.error.issues[0]?.message || '请检查接入信息。')
  const body = parsed.data
  return parse(onboardingOperationSchema, await request(onboardingPath(orgId), token, {
    ...body, ...(body.kind === 'person' && body.scope === 'all' ? { vehicle_ids: [] } : {}),
    idempotency_key: z.string().uuid().parse(idempotencyKey),
  }, signal))
}
export async function fetchOnboardingOperations(orgId: string, token: string, signal?: AbortSignal): Promise<OnboardingOperation[]> {
  return parse(z.array(onboardingOperationSchema), await request(onboardingPath(orgId), token, undefined, signal))
}
export async function fetchOnboardingOperation(orgId: string, token: string, operationId: string, signal?: AbortSignal): Promise<OnboardingOperation> {
  return parse(onboardingOperationSchema, await request(`${onboardingPath(orgId)}/${encodeURIComponent(operationId)}`, token, undefined, signal))
}
export async function retryOnboarding(orgId: string, token: string, operationId: string, signal?: AbortSignal): Promise<OnboardingOperation> {
  return parse(onboardingOperationSchema, await request(`${onboardingPath(orgId)}/${encodeURIComponent(operationId)}/retry`, token, {}, signal))
}
export async function createInstallationTicket(orgId: string, token: string, operationId: string, signal?: AbortSignal): Promise<InstallationTicket> {
  return parse(installationTicketSchema, await request(`${onboardingPath(orgId)}/${encodeURIComponent(operationId)}/installation-ticket`, token, {}, signal))
}

export async function renameSelf(token: string, name: string) {
  await request('/me/username', token, { name: name.trim() }, undefined, 'auth')
}

async function remove(path: string, token: string) {
  await request(path, token, undefined, undefined, 'admin', 'DELETE')
}

export function removeVehicle(orgId: string, token: string, id: string) {
  return remove(`${orgPath(orgId)}/vehicles/${encodeURIComponent(id)}`, token)
}

export function removeMember(orgId: string, token: string, id: string) {
  return remove(`${orgPath(orgId)}/members/${encodeURIComponent(id)}`, token)
}

export function revokeAssignment(orgId: string, token: string, id: string) {
  return remove(`${orgPath(orgId)}/assignments/${encodeURIComponent(id)}`, token)
}

export async function createOrganization(token: string, name: string) {
  return parse(z.object({ org_id: z.string().uuid(), name: z.string() }),
    await request('/organizations', token, { name: name.trim() }))
}

export async function renameOrganization(orgId: string, token: string, name: string) {
  await request(`${orgPath(orgId)}/name`, token, { name: name.trim() })
}

export function disableOrganization(orgId: string, token: string) {
  return remove(orgPath(orgId), token)
}

export async function renameVehicle(orgId: string, token: string, id: string, name: string) {
  await request(`${orgPath(orgId)}/vehicles/${encodeURIComponent(id)}/name`, token, { name: name.trim() })
}
