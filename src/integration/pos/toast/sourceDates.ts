// Preserve the legacy café-local day and closeout semantics, using Intl
// instead of importing another date library into Next.
export const addCalendarDays=(day:string,n:number)=>
 new Date(Date.parse(day+"T12:00:00Z")+n*86400000).toISOString().slice(0,10);
export function localClock(now:Date,zone:string){
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",
  day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(now);
 const get=(name:string)=>parts.find(p=>p.type===name)?.value??"";
 return {today:get("year")+"-"+get("month")+"-"+get("day"),minutes:Number(get("hour"))*60+Number(get("minute"))};
}
export function sourceBusinessDay(now:Date,zone:string,closeoutHour:number){
 const local=localClock(now,zone);
 return local.minutes<closeoutHour*60?addCalendarDays(local.today,-1):local.today;
}
