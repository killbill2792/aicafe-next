function loopback(value){
  const u=new URL(value);
  if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password)throw Error('Browser verification accepts only local loopback app URLs');
  return u.href;
}
module.exports={loopback};
