import { useEffect, useState } from 'react'
import { api, errorMessage } from '../api'
import type { Dashboard, EmployeeDocument, LeaveBalance, LeaveRequest, UpcomingHoliday, User } from '../types'
import { Link } from '../router'
import { Icon } from '../components/icons'
import { ErrorText, PageHead, Person, StatusBadge } from '../components/ui'
import { dateRange, formatDate, formatDuration, formatTime } from '../format'
import { AbsenceLatenessPanel, AlertsPanel, DepartmentsPanel, OvertimePanel, ShiftPanel } from '../components/WorkforcePanels'
import { tr } from '../i18n'

export function DashboardPage({ user }: { user: User }) {
  const [dashboard, setDashboard] = useState<Dashboard | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [tick, setTick] = useState(0)
  const refresh = () => setTick((t) => t + 1)

  useEffect(() => {
    let active = true
    api
      .dashboard()
      .then((d) => {
        if (!active) return
        setDashboard(d)
        setError(null)
      })
      .catch((e) => active && setError(errorMessage(e)))
    return () => {
      active = false
    }
  }, [tick])

  // Management view is live: refresh every minute while the tab is visible.
  const live = dashboard?.role === 'overview'
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, 60_000)
    return () => window.clearInterval(id)
  }, [live])

  const greeting = tr('Welcome, {1}', { 1: user.name.split(' ')[0] })

  if (error) return <ErrorText message={error} />
  if (!dashboard) return <p className="muted">{tr("Loading…")}</p>

  if (dashboard.role === 'overview') {
    const s = dashboard.stats
    const w = dashboard.workforce
    return (
      <>
        <PageHead
          title={greeting}
          subtitle={tr("{1} · updated {2}", { 1: formatDate(w.date), 2: formatTime(w.now) })}
          actions={
            <button type="button" className="secondary" onClick={refresh}>
              {tr("Refresh")}
            </button>
          }
        />
        <div className="stats">
          <Stat
            label={tr("Total employees")}
            value={w.stats.workforce}
            hint={tr("{1} expected today · {2} on leave", { 1: w.stats.expected_today, 2: w.stats.on_leave })}
            to="/employees"
          />
          <Stat
            label={tr("In the factory now")}
            value={w.stats.present_now}
            hint={tr("{1} checked in · {2} left", { 1: w.stats.checked_in, 2: w.stats.checked_out })}
            to="/attendance"
          />
          <Stat
            label={tr("Absent")}
            value={w.stats.absent}
            hint={w.stats.not_arrived > 0 ? tr("{1} not arrived yet", { 1: w.stats.not_arrived }) : undefined}
            tone={w.stats.absent > 0 ? 'danger' : undefined}
            to="/attendance"
          />
          <Stat
            label={tr("Late")}
            value={w.stats.late}
            hint={w.stats.late > 0 ? tr("{1} in total", { 1: formatDuration(w.stats.late_minutes) }) : undefined}
            highlight={w.stats.late > 0}
            to="/attendance"
          />
          <Stat
            label={tr("Overtime this month")}
            display={formatDuration(w.overtime.month_minutes)}
            hint={tr("{1} today", { 1: formatDuration(w.overtime.today_minutes) })}
            to="/payroll"
          />
          <Stat
            label={tr("Pending leave requests")}
            value={s.pending_requests}
            hint={tr("{1} permissions", { 1: s.pending_permissions })}
            highlight={s.pending_requests > 0}
            to="/leave"
          />
        </div>
        <AlertsPanel alerts={w.alerts} />
        <div className="grid-2 section">
          <ShiftPanel workforce={w} />
          <DepartmentsPanel departments={w.departments} />
        </div>
        <div className="grid-2 section">
          <AbsenceLatenessPanel workforce={w} />
          <OvertimePanel overtime={w.overtime} />
        </div>
        <div className="grid-2">
          <RequestList title={tr("Waiting for your decision")} requests={dashboard.pending_requests} empty={tr("No pending requests.")} />
          <RequestList title={tr("On leave today")} requests={dashboard.on_leave_today} empty={tr("Everyone is in today.")} />
        </div>
        <ExpiringDocuments />
        <Holidays holidays={dashboard.upcoming_holidays} />
      </>
    )
  }

  return (
    <>
      <PageHead
        title={greeting}
        subtitle={
          dashboard.employee
            ? [
                dashboard.employee.job_title,
                dashboard.employee.department,
                dashboard.employee.manager && `Reports to ${dashboard.employee.manager}`,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        actions={<Link to="/leave" className="button">{tr("Request leave")}</Link>}
      />
      {!dashboard.employee && (
        <div className="card notice">{tr("Your account is not linked to an employee record yet. Ask an administrator.")}</div>
      )}

      {dashboard.team && (
        <>
          <h2 className="section-title">{tr("My team")}</h2>
          <div className="stats">
            <Stat label={tr("Team members")} value={dashboard.team.size} to="/employees" />
            <Stat
              label={tr("Waiting for your decision")}
              value={dashboard.team.pending_requests.length}
              highlight={dashboard.team.pending_requests.length > 0}
              to="/leave"
            />
            <Stat
              label={tr("Permissions to decide")}
              value={dashboard.team.pending_permissions}
              highlight={dashboard.team.pending_permissions > 0}
              to="/permissions"
            />
            <Stat label={tr("On leave today")} value={dashboard.team.on_leave_today.length} to="/leave" />
          </div>
          <div className="grid-2 section">
            <RequestList title={tr("Team requests to decide")} requests={dashboard.team.pending_requests} empty={tr("Nothing waiting for you.")} />
            <RequestList title={tr("Team on leave today")} requests={dashboard.team.on_leave_today} empty={tr("Your whole team is in today.")} />
          </div>
          <h2 className="section-title">{tr("My leave")}</h2>
        </>
      )}

      {dashboard.balances.length > 0 && <Balances balances={dashboard.balances} />}
      <RequestList title={tr("My recent requests")} requests={dashboard.recent_requests} empty={tr("You have not requested leave yet.")} own />
      <Holidays holidays={dashboard.upcoming_holidays} />
    </>
  )
}

/** Admins/HR: documents expired or expiring within 30 days. */
function ExpiringDocuments() {
  const [docs, setDocs] = useState<EmployeeDocument[]>([])

  useEffect(() => {
    let active = true
    api.documents
      .expiring()
      .then((d) => active && setDocs(d))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  if (docs.length === 0) return null
  return (
    <div className="alert alert-warning" role="note">
      <span className="alert-icon" aria-hidden>
        <Icon name="file" size={20} />
      </span>
      <div className="alert-body">
        <div className="alert-title">{tr("Documents expiring soon")}</div>
        <ul className="alert-list">
          {docs.map((d) => (
            <li key={d.id}>
              <span>
                <span className="strong">{d.employee?.full_name}</span> · {d.title}
              </span>
              <span className="alert-date">
                {d.status === 'expired' ? tr("Expired") : tr("Expires in {1} days", { 1: d.days_left })} · {formatDate(d.expires_at)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function Holidays({ holidays }: { holidays: UpcomingHoliday[] }) {
  if (holidays.length === 0) return null
  return (
    <div className="alert alert-holiday" role="note">
      <span className="alert-icon" aria-hidden>
        <Icon name="sun" size={20} />
      </span>
      <div className="alert-body">
        <div className="alert-title">{tr("Upcoming public holidays")}</div>
        <ul className="alert-list">
          {holidays.map((h) => (
            <li key={`${h.name}-${h.start_date}`}>
              <span className="strong">{h.name}</span>
              <span className="alert-date">{dateRange(h.start_date, h.end_date)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function Stat({
  label,
  value,
  display,
  hint,
  to,
  highlight,
  tone,
}: {
  label: string
  value?: number
  /** Preformatted value (e.g. a duration) instead of a number. */
  display?: string
  hint?: string
  to: string
  highlight?: boolean
  tone?: 'danger'
}) {
  return (
    <Link to={to} className={`card stat ${highlight ? 'highlight' : ''} ${tone === 'danger' ? 'stat-danger' : ''}`}>
      <div className="stat-value">{display ?? value}</div>
      <div className="stat-label">{label}</div>
      {hint && <div className="muted small">{hint}</div>}
    </Link>
  )
}

export function Balances({ balances }: { balances: LeaveBalance[] }) {
  return (
    <div className="stats">
      {balances.map((b) => (
        <div key={b.leave_type.id} className="card stat">
          <div className="stat-value">{b.remaining ?? '∞'}</div>
          <div className="stat-label">{tr("{1} remaining", { 1: tr(b.leave_type.name) })}</div>
          <div className="muted small">
            {b.allowance === null
              ? tr("No annual limit")
              : b.allowance !== b.full_allowance
                ? tr("{1} this year (prorated from {2})", { 1: b.allowance, 2: b.full_allowance })
                : tr("{1} per year", { 1: b.allowance })}{' '}
            · {b.approved} {tr("taken")}
            {b.pending > 0 && tr("· {1} pending", { 1: b.pending })}
          </div>
        </div>
      ))}
    </div>
  )
}

function RequestList({
  title,
  requests,
  empty,
  own = false,
}: {
  title: string
  requests: LeaveRequest[]
  empty: string
  /** The viewer's own requests: no need to repeat their name and photo. */
  own?: boolean
}) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        {requests.length > 0 && (
          <Link to="/leave" className="small">
            {tr("Open leave →")}
          </Link>
        )}
      </div>
      {requests.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul className="list">
          {requests.map((r) => (
            <li key={r.id}>
              {own ? (
                <div>
                  <div className="strong">{tr(r.leave_type.name)}</div>
                  <div className="muted small">
                    {dateRange(r.start_date, r.end_date)} · {r.days} {tr("day")}{r.days === 1 ? '' : tr("s")}
                  </div>
                </div>
              ) : (
                <Person
                  name={r.employee.full_name}
                  detail={tr("{1} · {2} · {3} day{4}", { 1: tr(r.leave_type.name), 2: dateRange(r.start_date, r.end_date), 3: r.days, 4: r.days === 1 ? '' : 's' })}
                />
              )}
              <StatusBadge status={r.status} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
