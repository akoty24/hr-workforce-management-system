<?php

namespace Tests\Feature\Dashboard;

use App\Models\Attendance;
use App\Models\Department;
use App\Models\Employee;
use App\Models\EmployeeStatus;
use App\Models\LeaveRequest;
use App\Models\LeaveStatus;
use App\Models\LeaveType;
use App\Models\Tenant;
use App\Models\User;
use App\Models\UserRole;
use Carbon\CarbonImmutable;
use Tests\Concerns\CreatesTenants;
use Tests\Concerns\RefreshTestDatabase;
use Tests\TestCase;

class WorkforceOverviewTest extends TestCase
{
    use CreatesTenants, RefreshTestDatabase;

    private Tenant $acme;

    private User $hr;

    private User $staff;

    protected function setUp(): void
    {
        parent::setUp();

        config(['hr.weekend_days' => [5, 6], 'hr.timezone' => 'Africa/Cairo']);
        // Wednesday 2 Dec 2026, 10:00 in Cairo (UTC+2). Schedule 09:00–17:00, 15 min grace.
        $this->travelTo(CarbonImmutable::parse('2026-12-02 08:00:00', 'UTC'));

        $this->acme = $this->createTenant('acme');

        $this->asTenant($this->acme, function () {
            $this->hr = User::factory()->create(['role' => UserRole::Hr]);
            $this->staff = User::factory()->create();

            $production = Department::create(['name' => 'Production']);
            $packing = Department::create(['name' => 'Packing']);

            $onTime = Employee::create(['employee_code' => 'E1', 'first_name' => 'Ali', 'last_name' => 'A', 'department_id' => $production->id]);
            $late = Employee::create(['employee_code' => 'E2', 'first_name' => 'Badr', 'last_name' => 'B', 'department_id' => $production->id]);
            $onLeave = Employee::create(['employee_code' => 'E3', 'first_name' => 'Carma', 'last_name' => 'C', 'department_id' => $packing->id]);
            Employee::create(['employee_code' => 'E4', 'first_name' => 'Dina', 'last_name' => 'D', 'department_id' => $packing->id]);
            Employee::create(['employee_code' => 'E5', 'first_name' => 'Ehab', 'last_name' => 'E', 'status' => EmployeeStatus::Terminated]);

            // Today: one on time and still inside, one 40 minutes late.
            Attendance::create(['employee_id' => $onTime->id, 'date' => '2026-12-02', 'check_in_at' => '2026-12-02 06:50:00']);
            Attendance::create(['employee_id' => $late->id, 'date' => '2026-12-02', 'check_in_at' => '2026-12-02 07:40:00', 'late_minutes' => 40]);

            // Yesterday: 10 hours worked (2 h overtime) and one missing check-out.
            Attendance::create(['employee_id' => $onTime->id, 'date' => '2026-12-01', 'check_in_at' => '2026-12-01 06:00:00', 'check_out_at' => '2026-12-01 16:00:00', 'worked_minutes' => 600]);
            Attendance::create(['employee_id' => $late->id, 'date' => '2026-12-01', 'check_in_at' => '2026-12-01 07:00:00']);

            $annual = LeaveType::create(['name' => 'Annual', 'days_per_year' => 21]);
            LeaveRequest::create([
                'employee_id' => $onLeave->id, 'leave_type_id' => $annual->id,
                'start_date' => '2026-12-01', 'end_date' => '2026-12-03', 'days' => 3, 'status' => LeaveStatus::Approved,
            ]);
        });
    }

    public function test_management_sees_the_live_workforce_picture(): void
    {
        $this->actingAs($this->hr, 'web');

        $data = $this->getJson('/api/v1/dashboard')->assertOk()->json('data.workforce');

        $this->assertSame('2026-12-02', $data['date']);
        $this->assertSame([
            'workforce' => 4, 'expected_today' => 3, 'present_now' => 2, 'checked_in' => 2, 'checked_out' => 0,
            'on_leave' => 1, 'absent' => 1, 'not_arrived' => 0, 'late' => 1, 'late_minutes' => 40,
        ], $data['stats']);

        $this->assertSame('in_progress', $data['shift']['phase']);
        $this->assertSame(13, $data['shift']['progress']); // 60 of 480 minutes
        $this->assertSame(67, $data['shift']['attendance_rate']);

        $departments = collect($data['departments'])->keyBy('name');
        $this->assertSame(2, $departments['Production']['present']);
        $this->assertSame(1, $departments['Packing']['on_leave']);
        $this->assertSame(1, $departments['Packing']['absent']);

        $this->assertSame('Badr B', $data['late_list'][0]['full_name']);
        $this->assertSame('09:40', $data['late_list'][0]['check_in']);
        $this->assertSame('Dina D', $data['absent_list'][0]['full_name']);

        $this->assertSame(120, $data['overtime']['month_minutes']);
        $this->assertSame('Ali A', $data['overtime']['top'][0]['full_name']);

        $alerts = collect($data['alerts'])->keyBy('type');
        $this->assertSame('danger', $alerts['absent_today']['level']); // 1 of 3 expected
        $this->assertSame(1, $alerts['late_today']['count']);
        $this->assertSame(1, $alerts['missing_checkout']['count']);
    }

    public function test_nobody_is_absent_before_the_grace_period_ends(): void
    {
        $this->travelTo(CarbonImmutable::parse('2026-12-02 07:10:00', 'UTC')); // 09:10 Cairo
        $this->actingAs($this->hr, 'web');

        $data = $this->getJson('/api/v1/dashboard')->assertOk()->json('data.workforce');

        $this->assertSame(0, $data['stats']['absent']);
        $this->assertSame(1, $data['stats']['not_arrived']);
        $this->assertNotContains('absent_today', array_column($data['alerts'], 'type'));
    }

    public function test_weekend_is_an_off_day(): void
    {
        $this->travelTo(CarbonImmutable::parse('2026-12-04 08:00:00', 'UTC')); // Friday
        $this->actingAs($this->hr, 'web');

        $this->getJson('/api/v1/dashboard')->assertOk()
            ->assertJsonPath('data.workforce.shift.phase', 'off_day')
            ->assertJsonPath('data.workforce.stats.absent', 0);
    }

    public function test_employees_do_not_get_the_workforce_overview(): void
    {
        $this->actingAs($this->staff, 'web');

        $this->getJson('/api/v1/dashboard')->assertOk()->assertJsonMissingPath('data.workforce');
    }
}
