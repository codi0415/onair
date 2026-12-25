// 화면에 쓰는 날짜 표현. 날짜는 전부 "YYYY-MM-DD" 문자열로만 다룹니다.
// Date 객체로 오가면 보는 사람의 시간대에 따라 하루가 밀립니다. 오늘 날짜는 kstDateKey()로 구합니다.
import { addDays, weekdayLabel, weekdayOf } from "@/lib/schoolCalendar";

export { addDays, weekdayLabel };

export function monthDay(date) {
  return `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일`;
}

// "1월 4일 월요일"
export function fullDate(date) {
  return `${monthDay(date)} ${weekdayLabel(date)}요일`;
}

export function mondayOf(date) {
  return addDays(date, -((weekdayOf(date) + 6) % 7));
}

// 첫 화면의 큰 제목. 일주일 안쪽은 요일이, 그 뒤는 날짜가 더 빨리 읽힙니다.
export function morningName(date, today) {
  if (date === today) return "오늘 아침";
  if (date === addDays(today, 1)) return "내일 아침";
  if (date > today && date < addDays(today, 7)) return `${weekdayLabel(date)}요일 아침`;
  return `${monthDay(date)} 아침`;
}
