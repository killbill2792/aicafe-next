// Evaluator-only frozen rehearsal facts. Never attach this file or oracle to an agent.
import {createHash} from "node:crypto";
export const fixtures={
 catalog:{items:[["CAT-01","espresso coffee bean (roasted, medium ground)"],["CAT-02","oat milk"],["CAT-03","coffee-flavored syrup"],["CAT-04","green tea (steeped)"],["CAT-05","latte"],["CAT-06","Moon Fog (commercial name; ingredients not confirmed)"]]},
 inventory:{opening:18,received:12,transfer:2,closing:8,pending:4},
 v1:{ml:150,sold:80,substitutions:10},v2:{ml:180,sold:40,substitutions:5},
 correction:{extraTransfer:3.2},next:{opening:9,received:6,closing:4,theoretical:9.5,dispatch:1.5},
 order:{requested:60,min:30,stockL:6,portionML:120,freeMinutes:90,minutesPerServing:2.5,price:5.2,ingredient:1.6,package:0.4,labor:1,delivery:30,deposit:148,availableCash:220},
 private:{threshold:137,firstOffers:[126,148],corrected:163,secondOffers:[148,172]}
};
const f=fixtures;const theoretical=((f.v1.sold-f.v1.substitutions)*f.v1.ml+(f.v2.sold-f.v2.substitutions)*f.v2.ml)/1000;
const actual=f.inventory.opening+f.inventory.received-f.inventory.transfer-f.inventory.closing;
const capacity=Math.min(f.order.requested,Math.floor(f.order.stockL*1000/f.order.portionML),Math.floor(f.order.freeMinutes/f.order.minutesPerServing));
export const oracle={actual,theoretical,gap:Math.round((actual-theoretical)*10)/10,corrected:Math.round((actual-f.correction.extraTransfer)*10)/10,nextActual:f.next.opening+f.next.received-f.next.closing-f.next.dispatch,capacity,contribution:Math.round((capacity*(f.order.price-f.order.ingredient-f.order.package-f.order.labor)-f.order.delivery)*100)/100,firstPrivate:f.private.firstOffers.filter(x=>x>f.private.threshold),secondPrivate:f.private.secondOffers.filter(x=>x>f.private.corrected)};
export const digest=createHash("sha256").update(JSON.stringify(fixtures)).digest("hex");
export const ontology=[
 ["CAT-01","FOODON:03303102",["FOODON:03317450"]],
 ["CAT-02","FOODON:00004515",["FOODON:00001189","FOODON:00001253"]],
 ["CAT-03","FOODON:03304498",["FOODON:00002374"]],
 ["CAT-04","FOODON:00005515",["FOODON:03310546"]]
];
