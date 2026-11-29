// @ts-check
/** @typedef {{fingerprint:string, passed:boolean}} VerificationReceipt */
/** @param {VerificationReceipt|null} receipt @param {string} current */
function canReuse(receipt,current){return receipt!==null&&receipt.passed===true&&receipt.fingerprint===current;}
module.exports={canReuse};
