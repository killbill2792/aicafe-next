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
/** The instant a café's clock shows this time on this day. */
export function clockTime(day:string,hour:number,zone:string){
 const wanted=Date.parse(day+"T00:00:00Z")+hour*3600000;
 let at=wanted;
 // The second pass settles an offset that changes between the first guess and the answer.
 for(let i=0;i<2;i++){
  const local=localClock(new Date(at),zone);
  at+=wanted-(Date.parse(local.today+"T00:00:00Z")+local.minutes*60000);
 }
 return at;
}
export function sourceBusinessDay(now:Date,zone:string,closeoutHour:number){
 const local=localClock(now,zone);
 return local.minutes<closeoutHour*60?addCalendarDays(local.today,-1):local.today;
}
