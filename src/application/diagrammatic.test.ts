import {expect,it} from "vitest";
import {checkedChart,chartTool} from "./diagrammatic";
it("uses Diagrammatic structural validation on supported chart data",async()=>{
  const spec={type:"column",items:[{label:"Monday",value:42}]};
  expect(checkedChart(spec)).toEqual(spec);
  expect(await chartTool.execute({spec})).toEqual({ok:true});
});
it("rejects invalid fields, excessive sizes and unsafe SVG passthrough",()=>{
  expect(()=>checkedChart({type:"column",items:[{label:"Monday",value:"42"}]})).toThrow();
  expect(()=>checkedChart({type:"column",items:[],width:100000})).toThrow();
  expect(()=>checkedChart({type:"column",items:[],dangerouslySetInnerHTML:{__html:"<script>bad()</script>"}})).toThrow();
});
