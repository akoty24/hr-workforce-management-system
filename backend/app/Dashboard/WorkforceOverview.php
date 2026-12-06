<?php

namespace App\Dashboard;

use App\Models\Attendance;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeDocument;
use App\Models\EmployeeStatus;
use App\Models\Holiday;
use App\Models\LeaveRequest;
use App\Models\LeaveStatus;
use App\Models\ShortLeave;
use App\Settings\CompanySettings;
use Carbon\CarbonImmutable;
use Illuminate\Support\Collection;

/**
 * Live workforce picture for the management home screen: who is in right
 * now, who is absent or late, headcount per department, the state of the
 * working day (the company schedule is the single shift), overtime, and
 * the things that need someone to act.
 *
 * Every "today" is the company-local day; attendance timestamps are UTC.
 */
final class WorkforceOverview
{
    /** Pending requests older than this many days are flagged. */
    private const STALE_REQUEST_DAYS = 2;

    /** Missing check-outs are looked for this many days back. */
    private const MISSING_CHECKOUT_DAYS = 7;

    /** Absence share of the expected workforce that turns the alert red. */
    private const ABSENCE_CRITICAL_RATE = 0.2;

    private const LIST_LIMIT = 8;

    public function __construct(private readonly CompanySettings $settings) {}

    /**
     * @return array<string, mixed>
     */
    public function build(): array
    {
        $settings = $this->settings->all();
        $tz = $settings['timezone'];
        $now = CarbonImmutable::now($tz);
        $today = $now->toDateString();
        $dailyMinutes = $this->settings->dailyMinutes();

        $start = $now->setTimeFromTimeString($settings['work_start']);
        $end = $now->setTimeFromTimeString($settings['work_end']);
        $lateAfter = $start->addMinutes($settings['grace_minutes']);

        $isWorkingDay = ! in_array($now->dayOfWeekIso, config('hr.weekend_days', []), true)
            && Holiday::datesBetween($now->startOfDay(), $now->startOfDay()) === [];

        // Workforce = everyone not terminated.
        $employees = Employee::query()
            ->where('status', '!=', EmployeeStatus::Terminated)
            ->with('department:id,name')
            ->get(['id', 'department_id', 'first_name', 'last_name', 'employee_code', 'job_title', 'status']);

        $onLeaveIds = LeaveRequest::query()
            ->where('status', LeaveStatus::Approved)
            ->whereDate('start_date', '<=', $today)
            ->whereDate('end_date', '>=', $today)
            ->pluck('employee_id')
            ->merge($employees->where('status', EmployeeStatus::OnLeave)->pluck('id'))
            ->flip();

        /** @var Collection<string, Attendance> $todayRecords */
        $todayRecords = Attendance::query()
            ->whereDate('date', $today)
            ->get(['id', 'employee_id', 'check_in_at', 'check_out_at', 'late_minutes', 'worked_minutes'])
            ->keyBy('employee_id');

        // Absence is only decided once the grace period is over on a working day.
        $absenceDecided = $isWorkingDay && $now->gt($lateAfter);

        $rows = $employees->map(function (Employee $e) use ($onLeaveIds, $todayRecords, $absenceDecided) {
            $record = $todayRecords->get($e->id);
            $state = match (true) {
                $record?->check_in_at !== null && $record->check_out_at === null => 'present',
                $record?->check_out_at !== null => 'left',
                $onLeaveIds->has($e->id) => 'on_leave',
                $absenceDecided => 'absent',
                default => 'not_arrived',
            };

            return ['employee' => $e, 'record' => $record, 'state' => $state];
        });

        $count = fn (string $state) => $rows->where('state', $state)->count();
        $expected = $rows->count() - $count('on_leave');
        $checkedIn = $count('present') + $count('left');

        $late = $rows
            ->filter(fn ($r) => ($r['record']?->late_minutes ?? 0) > 0)
            ->sortByDesc(fn ($r) => $r['record']->late_minutes)
            ->values();

        $absent = $rows->where('state', 'absent')->values();

        $overtime = $this->overtime($now, $dailyMinutes, $employees->keyBy('id'));
        $stillInsideAfterEnd = $now->gt($end) ? $count('present') : 0;

        $phase = match (true) {
            ! $isWorkingDay => 'off_day',
            $now->lt($start) => 'before',
            $now->lt($end) => 'in_progress',
            default => 'ended',
        };

        $stats = [
            'workforce' => $rows->count(),
            'expected_today' => $expected,
            'present_now' => $count('present'),
            'checked_in' => $checkedIn,
            'checked_out' => $count('left'),
            'on_leave' => $count('on_leave'),
            'absent' => $count('absent'),
            'not_arrived' => $count('not_arrived'),
            'late' => $late->count(),
            'late_minutes' => (int) $late->sum(fn ($r) => $r['record']->late_minutes),
        ];

        return [
            'date' => $today,
            'now' => $now->format('H:i'),
            'stats' => $stats,
            'shift' => [
                'name' => 'Main shift',
                'start' => $settings['work_start'],
                'end' => $settings['work_end'],
                'grace_minutes' => $settings['grace_minutes'],
                'phase' => $phase,
                'is_working_day' => $isWorkingDay,
                // Share of the scheduled day that has passed, 0–100.
                'progress' => match ($phase) {
                    'in_progress' => (int) round($start->diffInMinutes($now) / max(1, $start->diffInMinutes($end)) * 100),
                    'ended' => 100,
                    default => 0,
                },
                'attendance_rate' => $expected > 0 ? (int) round($checkedIn / $expected * 100) : null,
                'still_inside_after_end' => $stillInsideAfterEnd,
            ],
            'departments' => $this->departments($rows),
            'late_list' => $late->take(self::LIST_LIMIT)->map(fn ($r) => $this->person($r['employee'], [
                'check_in' => $r['record']->check_in_at?->setTimezone($tz)->format('H:i'),
                'late_minutes' => $r['record']->late_minutes,
            ]))->all(),
            'absent_list' => $absent->take(self::LIST_LIMIT)->map(fn ($r) => $this->person($r['employee']))->all(),
            'overtime' => $overtime,
            'alerts' => $this->alerts($stats, $expected, $absenceDecided, $stillInsideAfterEnd, $today),
        ];
    }

    /**
     * Headcount per department, split by today's state.
     *
     * @param  Collection<int, array{employee: Employee, record: Attendance|null, state: string}>  $rows
     * @return list<array<string, mixed>>
     */
    private function departments(Collection $rows): array
    {
        $names = Department::query()->pluck('name', 'id');

        return $rows
            ->groupBy(fn ($r) => $r['employee']->department_id ?? '')
            ->map(function (Collection $group, string $id) use ($names) {
                $by = $group->countBy('state');

                return [
                    'id' => $id === '' ? null : $id,
                    'name' => $id === '' ? null : ($names[$id] ?? null),
                    'total' => $group->count(),
                    'present' => ($by['present'] ?? 0) + ($by['left'] ?? 0),
                    'on_leave' => $by['on_leave'] ?? 0,
                    'absent' => $by['absent'] ?? 0,
                    'not_arrived' => $by['not_arrived'] ?? 0,
                ];
            })
            ->sortByDesc('total')
            ->values()
            ->all();
    }

    /**
     * Overtime = minutes worked beyond the scheduled day, the same rule the
     * payroll uses. Open records today count the time worked so far.
     *
     * @param  Collection<string, Employee>  $employees
     * @return array<string, mixed>
     */
    private function overtime(CarbonImmutable $now, int $dailyMinutes, Collection $employees): array
    {
        $today = $now->toDateString();

        $records = Attendance::query()
            ->whereDate('date', '>=', $now->startOfMonth()->toDateString())
            ->whereDate('date', '<=', $today)
            ->whereNotNull('check_in_at')
            ->get(['employee_id', 'date', 'check_in_at', 'check_out_at', 'worked_minutes']);

        $todayMinutes = 0;
        $byEmployee = [];

        foreach ($records as $record) {
            $worked = $record->worked_minutes;
            if ($worked === null) {
                // Still inside: only today's open record counts; older ones lack a check-out.
                if ($record->date->toDateString() !== $today) {
                    continue;
                }
                $worked = (int) $record->check_in_at->diffInMinutes($now);
            }

            $extra = max(0, $worked - $dailyMinutes);
            if ($extra === 0) {
                continue;
            }

            $byEmployee[$record->employee_id] = ($byEmployee[$record->employee_id] ?? 0) + $extra;
            if ($record->date->toDateString() === $today) {
                $todayMinutes += $extra;
            }
        }

        arsort($byEmployee);

        $top = [];
        foreach (array_slice($byEmployee, 0, 5, true) as $id => $minutes) {
            if ($employee = $employees->get($id)) {
                $top[] = $this->person($employee, ['minutes' => $minutes]);
            }
        }

        return [
            'today_minutes' => $todayMinutes,
            'month_minutes' => array_sum($byEmployee),
            'month_employees' => count($byEmployee),
            'multiplier' => $this->settings->all()['overtime_multiplier'],
            'top' => $top,
        ];
    }

    /**
     * Things management should act on. The client words them; each carries
     * a count, a severity and where to go.
     *
     * @param  array<string, int>  $stats
     * @return list<array{type: string, level: string, count: int, to: string}>
     */
    private function alerts(array $stats, int $expected, bool $absenceDecided, int $stillInside, string $today): array
    {
        $alerts = [];
        $add = function (string $type, string $level, int $count, string $to) use (&$alerts) {
            if ($count > 0) {
                $alerts[] = compact('type', 'level', 'count', 'to');
            }
        };

        if ($absenceDecided) {
            $critical = $expected > 0 && $stats['absent'] / $expected >= self::ABSENCE_CRITICAL_RATE;
            $add('absent_today', $critical ? 'danger' : 'warning', $stats['absent'], '/attendance');
        }

        $add('late_today', 'warning', $stats['late'], '/attendance');

        $add('missing_checkout', 'warning', Attendance::query()
            ->whereDate('date', '<', $today)
            ->whereDate('date', '>=', CarbonImmutable::parse($today)->subDays(self::MISSING_CHECKOUT_DAYS)->toDateString())
            ->whereNotNull('check_in_at')
            ->whereNull('check_out_at')
            ->count(), '/attendance');

        $add('stale_requests', 'warning', LeaveRequest::query()
            ->where('status', LeaveStatus::Pending)
            ->where('created_at', '<', now()->subDays(self::STALE_REQUEST_DAYS))
            ->count(), '/leave');

        $add('documents_expired', 'danger', EmployeeDocument::query()
            ->whereNotNull('expires_at')
            ->whereDate('expires_at', '<', now()->toDateString())
            ->count(), '/employees');

        $add('documents_expiring', 'warning', EmployeeDocument::query()
            ->whereNotNull('expires_at')
            ->whereDate('expires_at', '>=', now()->toDateString())
            ->whereDate('expires_at', '<=', now()->addDays(EmployeeDocument::WARN_DAYS)->toDateString())
            ->count(), '/employees');

        $add('pending_permissions', 'info', ShortLeave::query()->where('status', LeaveStatus::Pending)->count(), '/permissions');

        $add('overtime_running', 'info', $stillInside, '/attendance');

        $order = ['danger' => 0, 'warning' => 1, 'info' => 2];
        usort($alerts, fn ($a, $b) => $order[$a['level']] <=> $order[$b['level']]);

        return $alerts;
    }

    /**
     * @param  array<string, mixed>  $extra
     * @return array<string, mixed>
     */
    private function person(Employee $e, array $extra = []): array
    {
        return [
            'id' => $e->id,
            'full_name' => $e->full_name,
            'employee_code' => $e->employee_code,
            'department' => $e->department?->name,
        ] + $extra;
    }
}
