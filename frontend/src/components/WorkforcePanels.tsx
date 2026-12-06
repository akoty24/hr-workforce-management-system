import type { Workforce, WorkforceAlertType } from '../types'
import { Link } from '../router'
import { Icon } from './icons'
import { Person } from './ui'
import { formatDuration, formatTime } from '../format'
import { tr } from '../i18n'

/** Management home: live workforce panels built from /dashboard → workforce. */

const ALERT_TEXT: Record<WorkforceAlertType, string> = {
  absent_today: '{1} employees absent today without leave',
  late_today: '{1} employees arrived late today',
  missing_checkout: '{1} attendance records without check-out in the last 7 days',
  stale_requests: '{1} leave requests waiting more than 2 days',
  documents_expired: '{1} employee documents have expired',
  documents_expiring: '{1} employee documents expire within 30 days',
  pending_permissions: '{1} permission requests waiting for a decision',
  overtime_running: '{1} employees still inside after the shift ended',
}

const PHASE_TEXT: Record<Workforce['shift']['phase'], string> = {
  off_day: 'Day off',
  before: 'Not started',
  in_progress: 'In progress',
  ended: 'Ended',
}

export function AlertsPanel({ alerts }: { alerts: Workforce['alerts'] }) {
  return (
    <div className="card section">
      <div className="card-head">
        <h2>{tr('Needs your attention')}</h2>
        {alerts.length > 0 && <span className="count-pill">{alerts.length}</span>}
      </div>
      {alerts.length === 0 ? (
        <p className="muted">{tr('All clear. Nothing needs your action right now.')}</p>
      ) : (
        <ul className="wf-alerts">
          {alerts.map((a) => (
            <li key={a.type}>
              <Link to={a.to} className={`wf-alert wf-alert-${a.level}`}>
                <span className="wf-alert-icon" aria-hidden>
                  <Icon name={a.level === 'info' ? 'info' : 'alert'} size={18} />
                </span>
                <span className="wf-alert-text">{tr(ALERT_TEXT[a.type], { 1: a.count })}</span>
                <span className="wf-alert-level">{tr(a.level === 'danger' ? 'Urgent' : a.level === 'warning' ? 'Warning' : 'Info')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ShiftPanel({ workforce }: { workforce: Workforce }) {
  const { shift, stats } = workforce
  return (
    <div className="card">
      <div className="card-head">
        <h2>{tr('Shift status')}</h2>
        <span className={`phase-chip phase-${shift.phase}`}>{tr(PHASE_TEXT[shift.phase])}</span>
      </div>
      <div className="shift-name">
        <span className="strong">{tr(shift.name)}</span>
        <span className="muted small">
          {formatTime(shift.start)} – {formatTime(shift.end)} · {tr('{1} min grace', { 1: shift.grace_minutes })}
        </span>
      </div>
      <div
        className="shift-track"
        role="progressbar"
        aria-valuenow={shift.progress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={tr('Share of the shift that has passed')}
      >
        <div className="shift-fill" style={{ width: `${shift.progress}%` }} />
      </div>
      <div className="muted small shift-track-labels">
        <span>{formatTime(shift.start)}</span>
        <span>{tr('Now {1}', { 1: formatTime(workforce.now) })}</span>
        <span>{formatTime(shift.end)}</span>
      </div>
      <dl className="shift-facts">
        <div>
          <dt>{tr('Expected today')}</dt>
          <dd>{stats.expected_today}</dd>
        </div>
        <div>
          <dt>{tr('Checked in')}</dt>
          <dd>{stats.checked_in}</dd>
        </div>
        <div>
          <dt>{tr('Checked out')}</dt>
          <dd>{stats.checked_out}</dd>
        </div>
        <div>
          <dt>{tr('Attendance rate')}</dt>
          <dd>{shift.attendance_rate === null ? '—' : `${shift.attendance_rate}%`}</dd>
        </div>
        {stats.not_arrived > 0 && (
          <div>
            <dt>{tr('Not arrived yet')}</dt>
            <dd>{stats.not_arrived}</dd>
          </div>
        )}
        {shift.still_inside_after_end > 0 && (
          <div>
            <dt>{tr('Still inside after shift')}</dt>
            <dd>{shift.still_inside_after_end}</dd>
          </div>
        )}
      </dl>
    </div>
  )
}

const SEGMENTS = [
  { key: 'present', label: 'Present', cls: 'seg-present' },
  { key: 'on_leave', label: 'On leave', cls: 'seg-leave' },
  { key: 'absent', label: 'Absent', cls: 'seg-absent' },
  { key: 'not_arrived', label: 'Not arrived yet', cls: 'seg-pending' },
] as const

export function DepartmentsPanel({ departments }: { departments: Workforce['departments'] }) {
  const shown = SEGMENTS.filter((s) => departments.some((d) => d[s.key] > 0))
  return (
    <div className="card">
      <div className="card-head">
        <h2>{tr('Workforce by department')}</h2>
        <Link to="/departments" className="small">
          {tr('Open departments →')}
        </Link>
      </div>
      {departments.length === 0 ? (
        <p className="muted">{tr('No employees yet.')}</p>
      ) : (
        <>
          <ul className="dept-legend" aria-label={tr('Legend')}>
            {shown.map((s) => (
              <li key={s.key}>
                <span className={`dept-swatch ${s.cls}`} aria-hidden />
                {tr(s.label)}
              </li>
            ))}
          </ul>
          <ul className="dept-bars">
            {departments.map((d) => (
              <li key={d.id ?? 'none'}>
                <div className="dept-row-head">
                  <span className="strong">{d.name ?? tr('No department')}</span>
                  <span className="muted small num">
                    {tr('{1} of {2} present', { 1: d.present, 2: d.total })}
                  </span>
                </div>
                <div className="dept-bar">
                  {SEGMENTS.map((s) =>
                    d[s.key] > 0 ? (
                      <span
                        key={s.key}
                        className={`dept-seg ${s.cls}`}
                        style={{ flexGrow: d[s.key] }}
                        title={`${tr(s.label)}: ${d[s.key]}`}
                      />
                    ) : null,
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

export function AbsenceLatenessPanel({ workforce }: { workforce: Workforce }) {
  const { absent_list, late_list, stats } = workforce
  return (
    <div className="card">
      <div className="card-head">
        <h2>{tr('Absent and late today')}</h2>
        <Link to="/attendance" className="small">
          {tr('Open attendance →')}
        </Link>
      </div>
      <h3 className="wf-subhead">
        {tr('Absent')} <span className="muted">({stats.absent})</span>
      </h3>
      {absent_list.length === 0 ? (
        <p className="muted small">
          {stats.not_arrived > 0 && workforce.shift.phase !== 'off_day'
            ? tr('Absence is counted after the grace period.')
            : tr('No absences.')}
        </p>
      ) : (
        <ul className="list">
          {absent_list.map((p) => (
            <li key={p.id}>
              <Person name={p.full_name} detail={[p.employee_code, p.department].filter(Boolean).join(' · ')} />
              <span className="badge badge-rejected">{tr('Absent')}</span>
            </li>
          ))}
        </ul>
      )}
      <h3 className="wf-subhead">
        {tr('Late')} <span className="muted">({stats.late})</span>
      </h3>
      {late_list.length === 0 ? (
        <p className="muted small">{tr('Nobody was late today.')}</p>
      ) : (
        <ul className="list">
          {late_list.map((p) => (
            <li key={p.id}>
              <Person
                name={p.full_name}
                detail={[p.check_in && tr('In at {1}', { 1: formatTime(p.check_in) }), p.department].filter(Boolean).join(' · ')}
              />
              <span className="badge badge-pending">{formatDuration(p.late_minutes)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function OvertimePanel({ overtime }: { overtime: Workforce['overtime'] }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>{tr('Overtime')}</h2>
        <Link to="/payroll" className="small">
          {tr('Open payroll →')}
        </Link>
      </div>
      <div className="ot-figures">
        <div>
          <div className="stat-value">{formatDuration(overtime.month_minutes)}</div>
          <div className="muted small">{tr('This month · {1} employees', { 1: overtime.month_employees })}</div>
        </div>
        <div>
          <div className="stat-value">{formatDuration(overtime.today_minutes)}</div>
          <div className="muted small">{tr('Today so far')}</div>
        </div>
      </div>
      {overtime.top.length === 0 ? (
        <p className="muted small">{tr('No overtime recorded this month.')}</p>
      ) : (
        <>
          <h3 className="wf-subhead">{tr('Most overtime this month')}</h3>
          <ul className="list">
            {overtime.top.map((p) => (
              <li key={p.id}>
                <Person name={p.full_name} detail={p.department ?? undefined} />
                <span className="strong num">{formatDuration(p.minutes)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small ot-note">
        {tr('Time worked beyond the scheduled day, paid at ×{1}.', { 1: overtime.multiplier })}
      </p>
    </div>
  )
}
