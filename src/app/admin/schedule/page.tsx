'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { format, eachDayOfInterval, getDay, addMonths, subMonths, startOfWeek, endOfWeek, parseISO } from 'date-fns';
import ShiftInput from '@/components/ShiftInput';
import { calcDuration, shiftStringHours } from '@/lib/worktime';

// --- Type Definitions ---
interface Employee { 
  id: number; 
  name: string; 
  hourly_wage: number;
  default_work_hours?: string | null; 
  max_weekly_hours?: number | null; 
  max_weekly_days?: number | null; 
  annual_income_limit?: number | null;
  initial_income?: number | null;
  initial_income_year?: number | null;
}
interface ShiftRequest { employee_id: number; date: string; request_type: 'holiday' | 'work'; }
interface Shift { id: number; employee_id: number; date: string; start_time: string; end_time: string; }
interface DailyNote { date: string; note: string; }
interface Holiday { date: Date; name: string; }
type ScheduleState = Record<string, Record<number, string>>;
type ValidationErrorState = Record<string, Record<number, string | null>>;
type DailyNoteState = Record<string, string>;
type AnnualIncomeState = Record<number, { 
    totalIncome: number; 
    remainingDays: number | null; 
    thisMonthBudgetHours?: number; 
    remainingAnnualIncome?: number; 
    annualTotalHours?: number;
    annualScheduledHours?: number;
    annualTargetPercent?: number;
    thisMonthBudgetDays?: number;
    thisMonthScheduledDays?: number;
}>;

// --- Helper Functions ---
const getPayPeriodInterval = (date: Date) => {
    const year = date.getFullYear();
    const month = date.getMonth();
    const start = new Date(year, month, 1);
    const end = new Date(year, month + 1, 0);
    return { start, end };
};

const getInitialDateForPayPeriod = () => {
  return new Date();
};

// 休憩の控除ルールは lib/worktime.ts に集約（6時間以上の勤務で1時間控除）
const parseShiftTime = (time: string, withBreak: boolean = false): number => {
    if (!time || !time.includes('-')) return 0;
    if (withBreak) return shiftStringHours(time);
    const [start, end] = time.split('-');
    return calcDuration(start, end);
};

const getCurrentFiscalYear = (date: Date) => {
  return date.getFullYear();
};

export default function SchedulePage() {
  // --- State ---
  const [currentDate, setCurrentDate] = useState(getInitialDateForPayPeriod());
  const [days, setDays] = useState<Date[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [requests, setRequests] = useState<ShiftRequest[]>([]);
  const [schedule, setSchedule] = useState<ScheduleState>({});
  const [initialSchedule, setInitialSchedule] = useState<ScheduleState>({});
  const [dailyNotes, setDailyNotes] = useState<DailyNoteState>({});
  const [initialDailyNotes, setInitialDailyNotes] = useState<DailyNoteState>({});
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [validationErrors, setValidationErrors] = useState<ValidationErrorState>({});
  const [annualIncomes, setAnnualIncomes] = useState<AnnualIncomeState>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 自動作成のとき、今入っているシフトを残して空き枠だけ埋めるか
  const [keepExisting, setKeepExisting] = useState(true);

  // --- Validation Logic ---
  const validateSchedule = useCallback((currentSchedule: ScheduleState, allEmployees: Employee[]) => {
    const newErrors: ValidationErrorState = {};
    allEmployees.forEach(emp => {
        if (!emp.max_weekly_hours && !emp.max_weekly_days) return;
        const weeklyTotals: Record<string, { hours: number; days: number }> = {};
        Object.entries(currentSchedule).forEach(([dateStr, dailyShifts]) => {
            const shift = dailyShifts[emp.id];
            if (shift && shift.trim() !== '') {
                const weekStart = format(startOfWeek(parseISO(dateStr), { weekStartsOn: 1 }), 'yyyy-MM-dd');
                if (!weeklyTotals[weekStart]) { weeklyTotals[weekStart] = { hours: 0, days: 0 }; }
                const hours = parseShiftTime(shift, true);
                if (hours > 0) { weeklyTotals[weekStart].hours += hours; }
                weeklyTotals[weekStart].days += 1;
            }
        });
        Object.entries(currentSchedule).forEach(([dateStr, dailyShifts]) => {
            if (dailyShifts[emp.id]) {
                const weekStart = format(startOfWeek(parseISO(dateStr), { weekStartsOn: 1 }), 'yyyy-MM-dd');
                const totals = weeklyTotals[weekStart];
                if (!totals) return;
                let errorMsg = null;
                if (emp.max_weekly_hours && totals.hours > emp.max_weekly_hours) { errorMsg = `週${totals.hours.toFixed(1)}h/${emp.max_weekly_hours}h`; }
                if (emp.max_weekly_days && totals.days > emp.max_weekly_days) { errorMsg = `${errorMsg || ''} 週${totals.days}d/${emp.max_weekly_days}d`.trim(); }
                if (errorMsg) {
                    if (!newErrors[dateStr]) newErrors[dateStr] = {};
                    newErrors[dateStr][emp.id] = errorMsg;
                }
            }
        });
    });
    setValidationErrors(newErrors);
  }, []);

  // --- Data Fetching ---
  useEffect(() => {
    const fetchData = async () => {
      setIsLoading(true);
      setError(null);
      const { start, end } = getPayPeriodInterval(currentDate);
      const fetchStart = startOfWeek(start, { weekStartsOn: 1 });
      const fetchEnd = endOfWeek(end, { weekStartsOn: 1 });
      const startDateStr = format(fetchStart, 'yyyy-MM-dd');
      const endDateStr = format(fetchEnd, 'yyyy-MM-dd');
      setDays(eachDayOfInterval({ start, end }));

      try {
        const [empRes, reqRes, shiftRes, noteRes, holidayRes, companyHolidayRes] = await Promise.all([
          fetch('/api/employees'),
          fetch(`/api/shift-requests?startDate=${startDateStr}&endDate=${endDateStr}`),
          fetch(`/api/shifts?startDate=${startDateStr}&endDate=${endDateStr}`),
          fetch(`/api/notes?startDate=${startDateStr}&endDate=${endDateStr}`),
          fetch(`/api/holidays?startDate=${startDateStr}&endDate=${endDateStr}`),
          fetch('/api/company-holidays'),
        ]);

        if (!empRes.ok || !reqRes.ok || !shiftRes.ok || !noteRes.ok || !holidayRes.ok || !companyHolidayRes.ok) {
          throw new Error('基本データの取得に失敗しました。');
        }

        const employeesData: Employee[] = await empRes.json();
        const requestsData: ShiftRequest[] = await reqRes.json();
        const shiftsData: Shift[] = await shiftRes.json();
        const notesData: DailyNote[] = await noteRes.json();
        const nationalHolidays: Holiday[] = (await holidayRes.json()).map((h: { date: string; name: string }) => ({...h, date: parseISO(h.date)}));
        const companyHolidays: Holiday[] = (await companyHolidayRes.json()).map((h: { date: string; name: string }) => ({...h, date: parseISO(h.date)}));

        setEmployees(employeesData);
        setRequests(requestsData);
        setHolidays([...nationalHolidays, ...companyHolidays]);

        const fiscalYear = getCurrentFiscalYear(currentDate);
        const targetMonth = start.getMonth() + 1; // 1-12
        
        let annualSummaryData: { employee_id: number, total_income: number }[] = [];
        
        if (targetMonth > 1) {
            const pastStart = `${fiscalYear}-01-01`;
            const pastEnd = format(new Date(start.getTime() - 24 * 60 * 60 * 1000), 'yyyy-MM-dd');
            const annualSummaryRes = await fetch(`/api/reports/annual-summary?startDate=${pastStart}&endDate=${pastEnd}`);
            if (!annualSummaryRes.ok) {
                throw new Error('過去の年収サマリーの取得に失敗しました。');
            }
            annualSummaryData = await annualSummaryRes.json();
        }

        const newAnnualIncomes: AnnualIncomeState = {};
        employeesData.forEach(emp => {
            const summary = annualSummaryData.find(s => s.employee_id === emp.id);
            newAnnualIncomes[emp.id] = { totalIncome: summary?.total_income || 0, remainingDays: null };
        });
        setAnnualIncomes(newAnnualIncomes);

        const initialSchedule: ScheduleState = {};
        const fetchDaysInPeriod = eachDayOfInterval({ start: fetchStart, end: fetchEnd });
        fetchDaysInPeriod.forEach(day => {
            const dateStr = format(day, 'yyyy-MM-dd');
            initialSchedule[dateStr] = {};
            employeesData.forEach(emp => {
                initialSchedule[dateStr][emp.id] = '';
            });
        });

        shiftsData.forEach(shift => {
          if (!shift.date) return;
          const dateStr = shift.date.substring(0, 10);
          const startTime = shift.start_time ? shift.start_time.substring(0, 5) : null;
          const endTime = shift.end_time ? shift.end_time.substring(0, 5) : null;
          if (initialSchedule[dateStr]) {
            initialSchedule[dateStr][shift.employee_id] = startTime && endTime ? `${startTime}-${endTime}` : '';
          }
        });
        setSchedule(initialSchedule);
        setInitialSchedule(initialSchedule);
        validateSchedule(initialSchedule, employeesData);

        const newNotes: DailyNoteState = {};
        notesData.forEach(note => { 
          const dateStr = note.date.substring(0, 10);
          newNotes[dateStr] = note.note; 
        });
        setDailyNotes(newNotes);
        setInitialDailyNotes(newNotes);

      } catch (err) {
        console.error(err);
        setError(err instanceof Error ? err.message : '不明なエラーが発生しました。');
      } finally {
        setIsLoading(false);
      }
    };
    fetchData();
  }, [currentDate, validateSchedule]);

  // --- Calculate and update remaining days ---
  useEffect(() => {
    if (!employees.length || Object.keys(annualIncomes).length === 0) return;

    const newAnnualIncomesState: AnnualIncomeState = { ...annualIncomes };
    const { start } = getPayPeriodInterval(currentDate);
    const targetYear = start.getFullYear();
    const targetMonth = start.getMonth() + 1; // 1-12

    employees.forEach(emp => {
        const annualIncomeLimit = emp.annual_income_limit;
        if (!annualIncomeLimit || emp.hourly_wage <= 0) {
            // 上限なしのスタッフも、今月と年間の合計（時間・日数）は表示する
            let monthHours = 0;
            let monthDays = 0;
            days.forEach(day => {
                const shiftTime = schedule[format(day, 'yyyy-MM-dd')]?.[emp.id];
                if (shiftTime) {
                    monthHours += parseShiftTime(shiftTime, true);
                    monthDays += 1;
                }
            });
            const pastIncome = (annualIncomes[emp.id]?.totalIncome || 0)
                + ((emp.initial_income_year === targetYear) ? (emp.initial_income || 0) : 0);
            const annualScheduledHours = emp.hourly_wage > 0 ? pastIncome / emp.hourly_wage + monthHours : undefined;
            newAnnualIncomesState[emp.id] = {
                ...(newAnnualIncomesState[emp.id] || { totalIncome: 0 }),
                remainingDays: null,
                thisMonthBudgetHours: undefined,
                thisMonthBudgetDays: undefined,
                annualTotalHours: undefined,
                thisMonthScheduledDays: monthDays,
                annualScheduledHours,
            };
            return;
        }

        // --- DYNAMIC CALCULATION LOGIC ---
        const totalFiscalHours = annualIncomeLimit / emp.hourly_wage;
        
        // 過去実績（今年度1/1〜今月前日）
        const pastActualIncome = annualIncomes[emp.id]?.totalIncome || 0;
        // 初期収入（設定年が対象年の場合のみ）
        const pastInitialIncome = (emp.initial_income_year === targetYear) ? (emp.initial_income || 0) : 0;
        
        const totalPastIncome = pastActualIncome + pastInitialIncome;
        const totalPastHours = totalPastIncome / emp.hourly_wage;
        
        // 年間残り枠（時間）
        const remainingAnnualHours = Math.max(0, totalFiscalHours - totalPastHours);
        
        // 残り月数（当月を含む）
        const remainingMonths = Math.max(1, 13 - targetMonth);
        
        // 今月の予算枠
        const thisMonthBudgetHours = remainingAnnualHours / remainingMonths;

        let thisMonthScheduledHours = 0;
        let thisMonthScheduledDays = 0;
        days.forEach(day => {
            const dateStr = format(day, 'yyyy-MM-dd');
            const shiftTime = schedule[dateStr]?.[emp.id];
            if (shiftTime) {
                thisMonthScheduledHours += parseShiftTime(shiftTime, true);
                thisMonthScheduledDays += 1;
            }
        });

        const remainingThisMonthHours = thisMonthBudgetHours - thisMonthScheduledHours;
        const dailyHours = emp.default_work_hours ? parseShiftTime(emp.default_work_hours, true) : 8;
        
        let remainingDays = null;
        let thisMonthBudgetDays = 0;
        if (dailyHours > 0) {
            remainingDays = remainingThisMonthHours / dailyHours;
            thisMonthBudgetDays = thisMonthBudgetHours / dailyHours;
        }
        
        const annualScheduledHours = totalPastHours + thisMonthScheduledHours;
        const annualTargetPercent = (targetMonth / 12) * 100;
        
        newAnnualIncomesState[emp.id] = { 
            ...(newAnnualIncomesState[emp.id] || { totalIncome: 0 }), 
            remainingDays,
            thisMonthBudgetHours,
            remainingAnnualIncome: Math.max(0, annualIncomeLimit - totalPastIncome),
            annualTotalHours: totalFiscalHours,
            annualScheduledHours,
            annualTargetPercent,
            thisMonthBudgetDays,
            thisMonthScheduledDays
        };
    });

    setAnnualIncomes(newAnnualIncomesState);

  }, [schedule, employees, days, currentDate]); // Removed annualIncomes from dependency array

  // --- Event Handlers ---
  const handleScheduleChange = (date: string, employeeId: number, value: string) => {
    const newSchedule = { ...schedule, [date]: { ...schedule[date], [employeeId]: value } };
    setSchedule(newSchedule);
    validateSchedule(newSchedule, employees);
  };

  const handleNoteChange = (date: string, value: string) => {
    setDailyNotes(prev => ({ ...prev, [date]: value }));
  };

      const handleSave = async (force = false) => {
        if (isLoading && !force) return;
        setIsLoading(true);
        try {
          const shiftsToSave: Omit<Shift, 'id'>[] = [];
          const allDates = new Set([...Object.keys(schedule), ...Object.keys(initialSchedule)]);
          allDates.forEach(date => {
            const initialDailyShifts = initialSchedule[date] || {};
            const currentDailyShifts = schedule[date] || {};
            const allEmployeeIds = new Set([...Object.keys(initialDailyShifts).map(Number), ...Object.keys(currentDailyShifts).map(Number)]);
            
            allEmployeeIds.forEach(employeeId => {
              const initialTime = initialDailyShifts[employeeId] || '';
              const currentTime = currentDailyShifts[employeeId] || '';
    
              if (initialTime !== currentTime) {
                const [start_time, end_time] = currentTime ? currentTime.split('-').map(t => t.trim()) : ['', ''];
                shiftsToSave.push({ employee_id: employeeId, date, start_time, end_time });
              }
            });
          });
    
          const notesToSave = Object.entries(dailyNotes)
            .filter(([date, note]) => note !== (initialDailyNotes[date] || ''))
            .map(([date, note]) => ({ date: date.substring(0, 10), note }));
    
          if (shiftsToSave.length === 0 && notesToSave.length === 0) {
            alert("変更点がありません。");
            setIsLoading(false);
            return;
          }
    
          const payload = { shiftsToSave, force };
    
          if (shiftsToSave.length > 0) {
            const shiftResponse = await fetch('/api/shifts', { 
              method: 'POST', 
              headers: { 'Content-Type': 'application/json' }, 
              body: JSON.stringify(payload) 
            });
      
            if (!shiftResponse.ok) {
              const errorData = await shiftResponse.json();
              throw new Error(errorData.details || 'シフトの保存に失敗しました。');
            }
          }

          if (notesToSave.length > 0) {
            const noteSavePromises = notesToSave.map(note => 
              fetch('/api/notes', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(note)
              }).then(res => {
                if (!res.ok) return res.json().then(err => Promise.reject(err));
                return res.json();
              })
            );
            await Promise.all(noteSavePromises);
          }
    
          alert('シフトと備考を保存しました。');
          setInitialSchedule(schedule);
          setInitialDailyNotes(dailyNotes);
    
        } catch (err: unknown) {
          const errorMessage = err instanceof Error ? err.message : '保存中にエラーが発生しました。';
          if (errorMessage.includes('実績が入力済みのシフト')) {
            if (window.confirm('実績が入力済みのシフトが含まれています。実績を削除した上で変更を保存しますか？')) {
              handleSave(true);
            }
          } else {
            alert(errorMessage);
          }
        } finally {
          setIsLoading(false);
        }
      };  
      
  const handleGenerateSchedule = async () => {
    const message = keepExisting
        ? '今入っているシフトは残したまま、空いている所だけ自動で割り当てます。よろしいですか？'
        : 'この月のシフトをすべて作り直します。手で入力した内容も上書きされます。よろしいですか？';
    if (!window.confirm(message)) return;
    setIsLoading(true);
    setError(null);
    try {
        const { start, end } = getPayPeriodInterval(currentDate);
        const response = await fetch('/api/shifts/generate-schedule', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
                startDate: format(start, 'yyyy-MM-dd'), 
                endDate: format(end, 'yyyy-MM-dd'),
                keepExisting,
                // 画面で編集中（未保存）の内容も残せるように、今の表を送る
                baseSchedule: keepExisting ? schedule : undefined,
            }),
        });
        if (!response.ok) {
            const errorData = await response.json();
            throw new Error(errorData.error || '自動作成に失敗しました。');
        }
        const generatedSchedule = await response.json();
        
        const newSchedule: ScheduleState = JSON.parse(JSON.stringify(schedule));
        // 画面に表示している（在籍中の）従業員の分だけ反映する
        const visibleIds = new Set(employees.map(e => e.id));
        Object.entries(generatedSchedule).forEach(([date, shifts]) => {
            if (!newSchedule[date]) newSchedule[date] = {};
            Object.entries(shifts as Record<string, string>).forEach(([empId, time]) => {
                if (!visibleIds.has(Number(empId))) return;
                newSchedule[date][Number(empId)] = time === '休み' ? '' : time;
            });
        });

        setSchedule(newSchedule);
        validateSchedule(newSchedule, employees);

    } catch (err) {
        alert(err instanceof Error ? err.message : '自動作成中にエラーが発生しました。');
    } finally {
        setIsLoading(false);
    }
  };

  // --- Render ---
  const totalsByEmployee = useMemo(() => {
    const totals: Record<number, number> = {};
    employees.forEach(emp => { totals[emp.id] = 0; });
    days.forEach(day => {
        const dateStr = format(day, 'yyyy-MM-dd');
        if (schedule[dateStr]) {
            Object.entries(schedule[dateStr]).forEach(([employeeId, time]) => {
                totals[Number(employeeId)] += parseShiftTime(time, true);
            });
        }
    });
    return totals;
  }, [schedule, employees, days]);

  if (isLoading) return <p className="p-4 text-center">スケジュールを読み込み中...</p>;
  if (error) return <p className="p-4 text-center text-red-500">{error}</p>;

  return (
    <div className="p-2 flex flex-col h-full">
      <div className="flex-shrink-0 mb-2">
        <div className="relative flex flex-wrap items-center justify-center bg-white p-2 rounded shadow-sm gap-2 min-h-[48px]">
          {/* 中央: 月切替 */}
          <div className="flex items-center gap-2">
            <button onClick={() => setCurrentDate(subMonths(currentDate, 1))} className="px-3 py-1 bg-gray-200 rounded text-sm hover:bg-gray-300 transition-colors">前月</button>
            <h2 className="text-base font-semibold whitespace-nowrap">{format(currentDate, 'yyyy年 M月')} <span className="text-sm font-normal text-gray-500">({format(getPayPeriodInterval(currentDate).start, 'M/d')} - {format(getPayPeriodInterval(currentDate).end, 'M/d')})</span></h2>
            <button onClick={() => setCurrentDate(addMonths(currentDate, 1))} className="px-3 py-1 bg-gray-200 rounded text-sm hover:bg-gray-300 transition-colors">次月</button>
          </div>
          
          {/* 右側: アクションボタン */}
          <div className="absolute right-2 flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-gray-700 cursor-pointer" title="チェックを入れると、今入っているシフト（未保存の編集も含む）を残して空いている所だけ自動で埋めます。外すと月全体を作り直します。">
              <input type="checkbox" checked={keepExisting} onChange={(e) => setKeepExisting(e.target.checked)} className="h-3.5 w-3.5" />
              既存シフトを残す <span className="text-gray-400">ⓘ</span>
            </label>
            <button onClick={handleGenerateSchedule} className="py-1.5 px-4 bg-green-500 text-white text-sm font-bold rounded hover:bg-green-600 transition-colors disabled:bg-gray-400" disabled={isLoading} title="従業員の希望や週・年間の上限を考慮して、システムが自動的にシフトを割り当てます。">仮シフト割当 <span className="font-normal text-green-200">ⓘ</span></button>
            <button onClick={() => handleSave()} className="py-1.5 px-4 bg-blue-500 text-white text-sm font-bold rounded hover:bg-blue-600 transition-colors disabled:bg-gray-400" disabled={isLoading} title="作成・変更したシフトと備考をデータベースに保存します。">シフト保存 <span className="font-normal text-blue-200">ⓘ</span></button>
          </div>
        </div>
      </div>
      <div className="flex-grow overflow-auto">
        <table className="min-w-full border-collapse">
          <thead className="sticky top-0 z-10 shadow-[0_2px_10px_rgba(0,0,0,0.1)]">
            <tr className="bg-gray-100">
              <th className="border border-gray-300 p-2 w-28 bg-gray-100">日付</th>
              <th className="border border-gray-300 p-2 w-24 bg-gray-100">備考</th>
              <th className="border border-gray-300 p-2 bg-gray-100">人数</th>
              {employees.map((emp) => <th key={emp.id} className="border border-gray-300 p-2 whitespace-nowrap text-center align-middle min-w-[90px] bg-gray-100">{emp.name}</th>)}
              <th className="border border-gray-300 p-2 bg-gray-100">日別合計</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => {
              const dateStr = format(day, 'yyyy-MM-dd');
              const dayOfWeek = ['日', '月', '火', '水', '木', '金', '土'][getDay(day)];
              const holiday = holidays.find(h => format(h.date, 'yyyy-MM-dd') === dateStr);
              const isWeekendOrHoliday = dayOfWeek === '日' || dayOfWeek === '土' || !!holiday;
              const dailyShifts = schedule[dateStr] || {};
              const headcount = Object.values(dailyShifts).filter(v => v && v.trim() !== '').length;
              const dailyTotalHours = Object.values(dailyShifts).reduce((acc, time) => acc + parseShiftTime(time, true), 0);

              return (
                <tr key={dateStr} className={isWeekendOrHoliday ? 'bg-gray-200' : ''}>
                  <td className={`border border-gray-300 p-2 whitespace-nowrap text-center w-28 ${isWeekendOrHoliday ? 'font-semibold text-red-600' : ''}`}>{format(day, 'M/d')} ({dayOfWeek})</td>
                  <td className="border border-gray-300 w-24"><input type="text" value={dailyNotes[dateStr] || holiday?.name || ''} onChange={(e) => handleNoteChange(dateStr, e.target.value)} disabled={!!holiday} className={`w-full p-1 bg-transparent focus:outline-none focus:bg-white text-center ${isWeekendOrHoliday ? 'text-red-600' : ''} ${!!holiday ? 'cursor-not-allowed' : ''}`}/></td>
                  <td className="border border-gray-300 p-2 text-center">{headcount > 0 ? headcount : ''}</td>
                  {employees.map((emp) => {
                    const request = requests.find(r => r.employee_id === emp.id && r.date.substring(0, 10) === dateStr);
                    const cellValue = schedule[dateStr]?.[emp.id] || '';
                    const validationError = validationErrors[dateStr]?.[emp.id];
                    return (
                      <td key={emp.id} className={`border border-gray-300 p-0 align-middle text-center ${validationError ? 'bg-red-200' : ''}`}>
                        <ShiftInput 
                          value={cellValue} 
                          onChange={(newValue) => handleScheduleChange(dateStr, emp.id, newValue)}
                          isRequested={!!request}
                          requestType={request?.request_type}
                          defaultHours={emp.default_work_hours || ''}
                          title={validationError || ''}
                        />
                      </td>
                    );
                  })}
                  <td className="border border-gray-300 p-2 text-center font-semibold">{dailyTotalHours > 0 ? dailyTotalHours.toFixed(2) : ''}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="bg-gray-50 sticky bottom-0 z-10 border-t-2 border-gray-400 shadow-[0_-2px_10px_rgba(0,0,0,0.1)]">
            <tr className="bg-gray-50">
                <td className="border border-gray-300 p-2 font-bold text-right sticky left-0 bg-gray-50" colSpan={3} title="年間の残り枠から逆算した今月の推奨時間と消化率です">今月の稼働 (時間) <span className="text-xs font-normal text-gray-500">ⓘ</span></td>
                {employees.map(emp => {
                    const budgetHours = annualIncomes[emp.id]?.thisMonthBudgetHours || 0;
                    const scheduledHours = totalsByEmployee[emp.id] || 0;
                    const percent = budgetHours > 0 ? Math.min(100, Math.round((scheduledHours / budgetHours) * 100)) : 0;
                    const isOver = scheduledHours > budgetHours;
                    const hasLimit = emp.annual_income_limit && emp.annual_income_limit > 0;
                    return (
                        <td key={emp.id} className="border border-gray-300 p-2 text-center align-middle">
                            {hasLimit && budgetHours > 0 ? (
                                <div className="text-xs">
                                    <div className={`mb-0.5 ${isOver ? 'text-red-600 font-bold' : 'text-gray-700'}`}>
                                        {scheduledHours.toFixed(1)} / {budgetHours.toFixed(1)} h
                                    </div>
                                    <div className="w-full bg-gray-200 rounded-full h-1.5 mx-auto">
                                        <div className={`h-1.5 rounded-full ${isOver ? 'bg-red-500' : (percent > 80 ? 'bg-yellow-500' : 'bg-blue-500')}`} style={{ width: `${percent}%` }}></div>
                                    </div>
                                </div>
                            ) : !hasLimit ? (
                                <div className="text-xs text-gray-700" title="年間上限が未設定のため合計のみ表示">{scheduledHours.toFixed(1)} h</div>
                            ) : '-'}
                        </td>
                    );
                })}
                <td className="border border-gray-300 p-2"></td>
            </tr>
            <tr className="bg-gray-50">
                <td className="border border-gray-300 p-2 font-bold text-right sticky left-0 bg-gray-50" colSpan={3} title="年間の残り枠から逆算した今月の推奨日数と消化率です">今月の稼働 (日数) <span className="text-xs font-normal text-gray-500">ⓘ</span></td>
                {employees.map(emp => {
                    const budgetDays = annualIncomes[emp.id]?.thisMonthBudgetDays || 0;
                    const scheduledDays = annualIncomes[emp.id]?.thisMonthScheduledDays || 0;
                    const percent = budgetDays > 0 ? Math.min(100, Math.round((scheduledDays / budgetDays) * 100)) : 0;
                    const isOver = scheduledDays > budgetDays;
                    const hasLimit = emp.annual_income_limit && emp.annual_income_limit > 0;
                    return (
                        <td key={emp.id} className="border border-gray-300 p-2 text-center align-middle">
                            {hasLimit && budgetDays > 0 ? (
                                <div className="text-xs">
                                    <div className={`mb-0.5 ${isOver ? 'text-red-600 font-bold' : 'text-gray-700'}`}>
                                        {scheduledDays} / {budgetDays.toFixed(1)} 日
                                    </div>
                                    <div className="w-full bg-gray-200 rounded-full h-1.5 mx-auto">
                                        <div className={`h-1.5 rounded-full ${isOver ? 'bg-red-500' : (percent > 80 ? 'bg-yellow-500' : 'bg-blue-500')}`} style={{ width: `${percent}%` }}></div>
                                    </div>
                                </div>
                            ) : !hasLimit ? (
                                <div className="text-xs text-gray-700" title="年間上限が未設定のため合計のみ表示">{scheduledDays} 日</div>
                            ) : '-'}
                        </td>
                    );
                })}
                <td className="border border-gray-300 p-2"></td>
            </tr>
            <tr className="bg-gray-100">
                <td className="border border-gray-300 p-2 font-bold text-right sticky left-0 bg-gray-100" colSpan={3} title="年間の上限時間に対する現在（予定込）の消化状況です。縦線は今月末までの目安。目安の8割を超えると黄色、越えると赤。">年間の消化状況 <span className="text-xs font-normal text-gray-500">ⓘ</span></td>
                {employees.map(emp => {
                    const totalHours = annualIncomes[emp.id]?.annualTotalHours || 0;
                    const scheduledHours = annualIncomes[emp.id]?.annualScheduledHours || 0;
                    const targetPercent = annualIncomes[emp.id]?.annualTargetPercent || 0;
                    const percent = totalHours > 0 ? Math.min(100, (scheduledHours / totalHours) * 100) : 0;
                    const isOver = scheduledHours > totalHours;
                    // 「今月の稼働」と同じ基準: 赤線（今月までの目安）の8割を超えたら黄色、越えたら赤
                    const rawPercent = totalHours > 0 ? (scheduledHours / totalHours) * 100 : 0;
                    const isPastLine = rawPercent > targetPercent;
                    const isNearLine = targetPercent > 0 && rawPercent > targetPercent * 0.8;
                    const hasLimit = emp.annual_income_limit && emp.annual_income_limit > 0;
                    return (
                        <td key={emp.id} className="border border-gray-300 p-2 text-center align-middle">
                            {hasLimit && totalHours > 0 ? (
                                <div className="text-xs relative">
                                    <div className={`mb-0.5 ${isOver || isPastLine ? 'text-red-600 font-bold' : 'text-gray-700'}`}>
                                        {scheduledHours.toFixed(0)} / {totalHours.toFixed(0)} h
                                    </div>
                                    <div className="w-full bg-gray-300 rounded-full h-2 mx-auto relative overflow-hidden">
                                        <div className={`h-2 rounded-full ${isOver || isPastLine ? 'bg-red-500' : (isNearLine ? 'bg-yellow-500' : 'bg-green-500')}`} style={{ width: `${percent}%` }}></div>
                                        <div className="absolute top-0 bottom-0 border-l-2 border-red-600" style={{ left: `${targetPercent}%`, zIndex: 10 }}></div>
                                    </div>
                                </div>
                            ) : !hasLimit && annualIncomes[emp.id]?.annualScheduledHours !== undefined ? (
                                <div className="text-xs text-gray-700" title="年間上限が未設定のため合計のみ表示">{scheduledHours.toFixed(0)} h</div>
                            ) : '-'}
                        </td>
                    );
                })}
                <td className="border border-gray-300 p-2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}