const formatter = new Intl.DateTimeFormat('en-GB',{
  timeZone:'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit',
});

export function businessDate(now=new Date()) {
  const fields=Object.fromEntries(formatter.formatToParts(now).map(part=>[part.type,part.value]));
  return fields.year+'-'+fields.month+'-'+fields.day;
}
