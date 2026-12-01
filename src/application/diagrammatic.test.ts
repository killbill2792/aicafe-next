import {expect,it} from "vitest";
import {CHART_TYPES,validateSpec} from "diagrammatic/spec";
import {checkedChart,chartTool,diagrammaticGuidance} from "./diagrammatic";

it("preserves the installed native chart contract, including its acceptance and rejection behavior",async()=>{
  // Synthetic, non-business fixtures test transport parity, not what the AI
  // must generate. The installed validator decides every data-shape outcome.
  const inputs:unknown[]=[
    {type:"column",items:[{label:"Example A",value:42}]},
    {type:"column",items:[{label:"Example B",value:"42"}]},
    {type:"column",items:[{label:"Example C",value:0}]},
    {type:"column",items:[]},
    {type:"not-a-native-chart"},
    {type:"column"},
    {type:"line",v:"unsupported-version"},
  ];
  for(const input of inputs){
    let accepted=false;
    let nativeError="";
    try{validateSpec(input);accepted=true;}catch(error){nativeError=error instanceof Error?error.message:String(error);}
    if(accepted){
      expect(checkedChart(input)).toEqual(validateSpec(input));
      expect(await chartTool.execute({spec:input})).toEqual({ok:true});
    }else{
      expect(()=>checkedChart(input)).toThrow(nativeError);
      expect(await chartTool.execute({spec:input})).toEqual({ok:false,error:nativeError});
    }
  }
  expect(diagrammaticGuidance.guidance()).toContain(CHART_TYPES.join(", "));
});

it("retains execution-boundary resource and SVG security protections",()=>{
  expect(()=>checkedChart({type:"column",items:[],width:100000})).toThrow("Chart size");
  expect(()=>checkedChart({type:"column",items:[],dangerouslySetInnerHTML:{__html:"<script>bad()</script>"}})).toThrow("Unsafe chart property");
  expect(()=>checkedChart({type:"column",items:[],onClick:"bad"})).toThrow("Unsafe chart property");
  expect(()=>checkedChart({type:"column",items:[],href:"https://example.test"})).toThrow("Unsafe chart property");
  expect(()=>checkedChart({type:"column",items:Array.from({length:1001},()=>({label:"x",value:1}))})).toThrow();
});
