import { useEffect, useState, type PropsWithChildren, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Activity, Bell, Building2, ChevronDown, CircleUserRound, ClipboardList, LayoutDashboard, LogIn, Menu, MonitorPlay, PanelLeftClose, PanelLeftOpen, Truck, X } from 'lucide-react'
import { useIsMobile } from '../../hooks/use-mobile'
import { MockFleetControls, useMockFleet } from '../../app/MockFleetProvider'
import { DebugSection, DebugView } from './DebugView'

const sections = [
  ['fleet', '车队总览', LayoutDashboard],
  ['monitor', '车辆监控', MonitorPlay],
  ['drive', '远程驾驶', Truck],
  ['alerts', '告警中心', Bell],
  ['tasks', '任务管理', ClipboardList],
] as const

export type MainSection = typeof sections[number][0]

export function Brand() {
  return <span className="brand">
    <svg viewBox="0 0 40 28" width="36" height="26" fill="currentColor" aria-hidden="true">
      <path d="M0 3h7l5 14L18 3h6L13.5 26H8zM18 19l3.8-8.5L25 17l6-14h7l-10.5 23H22z" />
    </svg>
    <span>WheelOS</span>
  </span>
}

const sidebarKey = 'wheelos.sidebar.collapsed'

export function OperationsShell({ activeSection, onChangeSection, topBar, children, adminHref, busy = false }: PropsWithChildren<{
  activeSection: MainSection | 'admin'; onChangeSection: (section: MainSection) => void
  topBar: ReactNode; adminHref?: string; busy?: boolean
}>) {
  const mobile = useIsMobile()
  const narrow = useIsMobile(1200)
  const [drawer, setDrawer] = useState(false)
  const [preference, setPreference] = useState<boolean | undefined>(() => {
    try {
      const saved = window.localStorage.getItem(sidebarKey)
      if (saved !== null) return saved === 'true'
    } catch { /* Storage is optional. */ }
  })
  const collapsed = preference ?? narrow
  const toggle = collapsed ? '展开侧栏' : '收起侧栏'
  useEffect(() => {
    if (!mobile || busy) setDrawer(false)
  }, [mobile, busy])
  const navigation = <nav id="main-navigation" className="main-navigation" aria-label="主导航">
    {sections.map(([id, label, Icon]) => <button key={id} type="button" disabled={busy} title={label} aria-label={label}
      aria-current={activeSection === id ? 'page' : undefined} onClick={() => {
        setDrawer(false)
        onChangeSection(id)
      }}>
      <Icon size={19} aria-hidden="true" /><span>{label}</span>
    </button>)}
    {adminHref && <>
      <hr />
      <a href={adminHref} title={adminHref === '#/admin' ? '组织管理' : '退出预览并登录组织管理'} aria-label="组织管理"
        aria-current={activeSection === 'admin' ? 'page' : undefined} aria-disabled={busy} onClick={event => {
          if (busy) event.preventDefault()
          else setDrawer(false)
        }}><Building2 size={19} aria-hidden="true" /><span>组织管理</span></a>
    </>}
  </nav>

  return <div className={activeSection === 'admin' ? 'console-shell admin-shell' : 'console-shell'} data-collapsed={collapsed}>
    <a href="#workspace" className="skip-link" onClick={event => {
      event.preventDefault()
      document.getElementById('workspace')?.focus()
    }}>跳至主要内容</a>
    <DebugView navigation={mobile ? null : navigation} header={<>
      <div className="brand-group">
        {mobile ? <Dialog.Root open={drawer && !busy} onOpenChange={setDrawer}>
          <Dialog.Trigger className="sidebar-toggle" aria-label="打开导航" disabled={busy}><Menu size={21} aria-hidden="true" /></Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Overlay className="drawer-backdrop" />
            <Dialog.Content className="navigation-drawer" aria-describedby={undefined}>
              <header>
                <Dialog.Title><Brand /></Dialog.Title>
                <Dialog.Close className="icon-button" aria-label="关闭导航"><X size={20} aria-hidden="true" /></Dialog.Close>
              </header>
              {navigation}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root> : <button type="button" className="sidebar-toggle" title={toggle} aria-label={toggle}
          aria-controls="main-navigation" aria-expanded={!collapsed} onClick={() => {
            setPreference(!collapsed)
            try { localStorage.setItem(sidebarKey, String(!collapsed)) } catch { /* Keep the in-memory preference. */ }
          }}>
          {collapsed ? <PanelLeftOpen size={20} aria-hidden="true" /> : <PanelLeftClose size={20} aria-hidden="true" />}
        </button>}
        <Brand />
      </div>
      {topBar}
    </>}>{children}</DebugView>
  </div>
}

export function TopBar() {
  const mock = useMockFleet()
  const status = mock.error ? '数据不可用' : mock.paused ? '已暂停' : mock.map ? '模拟数据' : '加载中'
  return <div className="session">
    <span className="preview-status" title="本地合成数据，非真实车辆，禁止控制">
      <Activity size={15} aria-hidden="true" />{status} · 只读
    </span>
    {mock.vehicles.updatedAtWallMs && <time className="timestamp" title="模拟数据最近更新">
      {new Date(mock.vehicles.updatedAtWallMs).toLocaleString('zh-CN', { hour12: false })}
    </time>}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="account" aria-label="预览账号菜单" title="mock-observer">
        <CircleUserRound size={19} aria-hidden="true" /><ChevronDown size={14} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className="account-menu">
          <DropdownMenu.Label>mock-observer · 只读预览</DropdownMenu.Label>
          <DropdownMenu.Item asChild>
            <a href={mock.yard ? '?preview=1#/' : '?preview=1&demo=yard#/?page=drive&driveVehicle=sim-001'}>
              <MonitorPlay size={16} aria-hidden="true" />{mock.yard ? '返回八车模拟' : '查看园区相机演示'}
            </a>
          </DropdownMenu.Item>
          <DropdownMenu.Item asChild><a href={`${window.location.pathname}#/?page=monitor`}><LogIn size={16} />退出预览并登录平台</a></DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
    <DebugSection title="本地模拟环境"><MockFleetControls /></DebugSection>
  </div>
}
