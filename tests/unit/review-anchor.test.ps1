# Exercise the actual C# anchor implementation against deterministic UIA providers.
# No windows, focus changes, keyboard, mouse or clipboard.
$ErrorActionPreference='Stop'
$text=Get-Content (Join-Path $PSScriptRoot '../../src/workers/pin_worker.ps1') -Raw
$a=$text.IndexOf('class ReviewAnchor {'); $b=$text.IndexOf('static ushort ForegroundLanguage(', $a)
# [DICT-SHIMMER] Nhanh "reviewshimmer" chi goi Shimmer/UIA cua worker; harness nay co lap cac
# provider gia nen bo nhanh do truoc khi bien dich (toan bo C# van duoc safety-pin/pin-compile bien dich).
$slice=$text.Substring($a,$b-$a)
$s0=$slice.IndexOf('if (cmd == "reviewshimmer") {')
if($s0 -ge 0){ $s1=$slice.IndexOf('ReviewAnchor a;',$s0); if($s1 -gt $s0){ $slice=$slice.Substring(0,$s0)+$slice.Substring($s1) } }
$head=@'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
using TextPatternRange = TextRange;
public enum TextPatternRangeEndpoint { Start, End }
public enum TextUnit { Character }
public class TextRange {
 public TextPattern p; public bool match; public string fixedText; public int offS,offE; public bool precise; public int s,e;
 public string GetText(int max){
  if(precise){int a=Math.Max(0,Math.Min(s,p.value.Length)),b=Math.Max(a,Math.Min(e,p.value.Length));var x=p.value.Substring(a,b-a);return max>=0&&x.Length>max?x.Substring(0,max):x;}
  return fixedText??(match?(offS==0&&offE==0?"draft":"raft "):p.value);}
 public TextRange Clone(){return (TextRange)MemberwiseClone();}
 public int MoveEndpointByUnit(TextPatternRangeEndpoint ep,TextUnit u,int n){
  if(precise){int L=p.value.Length;if(ep==TextPatternRangeEndpoint.Start){s=Math.Max(0,Math.Min(L,s+n));if(e<s)e=s;}else{e=Math.Max(0,Math.Min(L,e+n));if(s>e)s=e;}return n;}
  if(ep==TextPatternRangeEndpoint.Start)offS+=n;else offE+=n;return n;}
 public void MoveEndpointByRange(TextPatternRangeEndpoint ep,TextRange r,TextPatternRangeEndpoint target){
  int v=target==TextPatternRangeEndpoint.Start?r.s:r.e;if(ep==TextPatternRangeEndpoint.Start){s=v;if(e<s)e=s;}else{e=v;if(s>e)s=e;}}
 public object GetAttributeValue(object key){return p.readonlyText;}
 public TextRange FindText(string str,bool back,bool ignore){
  if(p.precise){int i=p.value.IndexOf(str,StringComparison.Ordinal);return i<0?null:new TextRange{p=p,precise=true,s=i,e=i+str.Length};}
  int k=p.shiftFind?1:0;return p.value.Contains(str)?new TextRange{p=p,match=true,offS=k,offE=k}:null;}
 public void Select(){p.selected=this;if(precise){p.selS=s;p.selE=e;}}
 public int CompareEndpoints(TextPatternRangeEndpoint a,TextRange r,TextPatternRangeEndpoint b){
  if(precise&&r!=null&&r.precise){int x=a==TextPatternRangeEndpoint.Start?s:e,y=b==TextPatternRangeEndpoint.Start?r.s:r.e;return x.CompareTo(y);}
  return p.badSelection?1:0;}
}
public class TextPattern {
 public static object Pattern=new object(),IsReadOnlyAttribute=new object(); public string value="prefix draft suffix"; public TextRange selected; public bool badSelection,readonlyText,ignoreWrite,dropTail,shiftFind; public string selText;
 public bool precise; public int selS=-1,selE=-1;
 public TextRange DocumentRange {get{return precise?new TextRange{p=this,precise=true,s=0,e=value.Length}:new TextRange{p=this};}}
 public TextRange[] GetSelection(){
  if(precise){int a=selS<0?value.Length:selS,b=selE<0?value.Length:selE;return new[]{new TextRange{p=this,precise=true,s=a,e=b}};}
  return selText!=null?new[]{new TextRange{p=this,fixedText=selText}}:new[]{selected};}
}
public class ValuePattern {
 public static object Pattern=new object(); public ValuePattern Current {get{return this;}}
 public bool IsReadOnly; string current="",pending=null; int pendingReads=0; public int Writes; public bool Delayed,IgnoreSet;
 public string Value {get {if(pending!=null && --pendingReads<=0){current=pending;pending=null;}return current;}set{current=value;}}
 public void SetValue(string s){Writes++;if(IgnoreSet)return;if(Delayed){pending=s;pendingReads=3;}else Value=s;}
 public void Stage(string s){pending=s;pendingReads=3;}
}
public class AutomationElement {
 public AutomationElement Current {get{return this;}} public bool IsPassword,IsEnabled=true;
 public System.Windows.Rect BoundingRectangle = System.Windows.Rect.Empty;
 public ValuePattern p=new ValuePattern(); public string rid="field1";
 public bool rich,hybrid,mirror; public TextPattern t=new TextPattern();
 public bool TryGetCurrentPattern(object key,out object value){value=key==ValuePattern.Pattern?(object)p:t;return key==ValuePattern.Pattern?!rich||hybrid:rich;}
}
public class AnchorHarness {
 static AutomationElement el=new AutomationElement(); static bool locked=false,exists=true,elevated=false,fgOk=true;
 static bool DesktopOk(){return !locked;} static AutomationElement Focused(){return el;}
 static string RidOf(AutomationElement e){return e.rid;}
 static bool IsWindow(IntPtr h){return exists;} static void GetWindowThreadProcessId(IntPtr h,out uint p){p=1;} static IntPtr GetForegroundWindow(){return new IntPtr(1);}
 static bool IsElevated(uint p){return elevated;}
 static bool ModsDown(){return false;}
 const int ProofreadIdleMs=280; static int idleMs=10000; static int TypingIdle(){return idleMs;}
 static bool IsChild(IntPtr parent,IntPtr child){return true;}
 static string ClassName(IntPtr h){return "Mock";}
 static bool EditCls(string name){return false;}
 static bool IsPasswordCls(IntPtr h){return false;}
 static int GetWindowLong(IntPtr h,int idx){return 0;}
 const int GWL_STYLE=-16,ES_PASSWORD=32,WS_DISABLED=0x8000000;
 const uint WM_GETTEXTLENGTH=14,WM_GETTEXT=13,EM_GETSEL=176,EM_SETSEL=177;
 static IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l){return IntPtr.Zero;}
 static IntPtr SendMessage(IntPtr h,uint m,IntPtr w,StringBuilder l){return IntPtr.Zero;}
 static IntPtr SendMessage(IntPtr h,uint m,out int start,out int end){start=end=0;return IntPtr.Zero;}
 static Dictionary<string,object> ReplaceRaw(long f,string s){throw new Exception("unexpected native write");}
 struct KEYBDINPUT {public ushort wScan;public uint dwFlags;}
 struct Union {public KEYBDINPUT ki;}
 struct INPUT {public uint type;public Union u;}
 const uint INPUT_KEYBOARD=1,KEYEVENTF_UNICODE=4,KEYEVENTF_KEYUP=2;
 static uint SendInput(uint count,INPUT[] inputs,int size){
  var s="";for(int i=0;i<inputs.Length;i+=2)s+=(char)inputs[i].u.ki.wScan;
  el.p.Writes++;if(el.t.precise){var tp=el.t;int a0=tp.selS<0?tp.value.Length:tp.selS,b0=tp.selE<0?tp.value.Length:tp.selE;tp.value=tp.value.Substring(0,a0)+s+tp.value.Substring(b0);tp.selS=tp.selE=a0+s.Length;return count;}
  if(!el.t.ignoreWrite){el.t.value=el.t.value.Replace("draft",s);if(el.t.dropTail)el.t.value=el.t.value.TrimEnd('\n');}if(el.mirror)el.p.Value=el.t.value;return count;
 }
 static Dictionary<string,object> StateRaw(long t,long f,string rid){return new Dictionary<string,object>{{"fg",fgOk},{"focusOk",fgOk},{"isPassword",el.IsPassword},{"elevated",elevated}};}
 // [AI-SHIMMER] Harness khong ve lop Shimmer: stub de nhanh "reviewreplace" bien dich duoc.
 // Hieu ung that duoc kiem bang pin-compile + hybrid-shimmer.test.ps1.
 struct RECT {public int left{get;set;} public int top{get;set;} public int right{get;set;} public int bottom{get;set;}}
 static bool GetWindowRect(IntPtr h,out RECT r){r=new RECT();return false;}
 static void ShimmerFlash(long top,long focus,string rid,System.Windows.Rect box,string value,int segAt,string segment){}
 // [FIX-NO-STUCK-SELECTION] Mock cho cac helper that cua pin_worker ma nhanh review goi khi
 // selection/paste that bai. Logic that nam o safety-pin.test.ps1 + pin-compile.
 static void ReleaseModifiers(){}
 static void CollapseCaret(TextPattern t,int offset){}
 static void UnstickSelection(TextPattern t,TextRange[] original,int caretOffset){}
'@
$tail=@'
 public static void Check(string name){
  reviews.Clear();el=new AutomationElement();el.p.Value="prefix draft suffix";locked=false;exists=true;elevated=false;fgOk=true;idleMs=10000;
  if(name.StartsWith("rich"))el.rich=true;
  if(name=="rich-empty-value"){el.hybrid=true;el.p.Value="";}
  if(name=="capture-delayed"){el.p.Value="prefix ";el.p.Stage("prefix draft suffix");}
  var captured=ReviewRaw("reviewcapture","key",1,2,"field1","draft");
  if(!(bool)captured["ok"])throw new Exception("capture failed");
  bool expected=name=="exact"||name=="delayed"||name=="capture-delayed"||name=="rich"||name=="rich-empty-value"||name=="rich-selection";
  if(name=="duplicate-after-capture")el.p.Value="prefix draft draft suffix";
  if(name=="rich-changed")el.t.value="prefix edited suffix";
  if(name=="rich-readonly")el.t.readonlyText=true;
  if(name=="rich-selection")el.t.badSelection=true;
  if(name=="rich-selection-wrong"){el.t.badSelection=true;el.t.selText="other";}
  if(name=="delayed")el.p.Delayed=true;
  if(name=="changed")el.p.Value="prefix edited suffix";
  if(name=="rid")el.rid="field2";
  if(name=="password")el.IsPassword=true;
  if(name=="readonly")el.p.IsReadOnly=true;
  if(name=="locked")locked=true;
  if(name=="gone")exists=false;
  if(name=="elevated")elevated=true;
  if(name=="expired")reviews["key"].at=DateTime.UtcNow.AddSeconds(-1861);
  string before=el.rich?el.t.value:el.p.Value;
  var r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if((bool)r["ok"]!=expected||el.p.Writes!=(expected?1:0)||(el.rich?el.t.value:el.p.Value)!=(expected?"prefix FIX suffix":before))throw new Exception(name+" failed");
  if(!expected && !r.ContainsKey("stage"))throw new Exception(name+" has no stage");
  if(expected && (bool)ReviewRaw("reviewreplace","key",0,0,null,"AGAIN")["ok"])throw new Exception("duplicate accepted");
 }
 static void Prep(bool rich,string value,bool precise=false){
  reviews.Clear();el=new AutomationElement();el.rich=rich;el.p.Value=value;el.t.value=value;el.t.precise=precise;locked=false;exists=true;elevated=false;fgOk=true;idleMs=10000;
  if(!(bool)ReviewRaw("reviewcapture","key",1,2,"field1","draft")["ok"])throw new Exception("capture failed");
 }
 public static void RichTrailingNewline(){
  Prep(true,"prefix draft suffix\n");el.t.dropTail=true;
  var r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.t.value!="prefix FIX suffix")throw new Exception("rich-trailing-newline failed: "+r["reason"]+" "+r["stage"]);
 }
 public static void RichShiftedFind(){
  Prep(true,"prefix draft suffix");el.t.shiftFind=true;
  var r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.t.value!="prefix FIX suffix")throw new Exception("rich-shifted-findtext failed: "+r["reason"]+" "+r["stage"]);
 }
 public static void RichNotApplied(){
  Prep(true,"prefix draft suffix");el.t.ignoreWrite=true;
  var r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if((bool)r["ok"]||(string)r["reason"]!="write-not-applied"||!r.ContainsKey("stage")||el.t.value!="prefix draft suffix")throw new Exception("rich-not-applied failed: "+r["reason"]);
  if((bool)ReviewRaw("reviewreplace","key",0,0,null,"FIX")["ok"]||el.p.Writes!=1)throw new Exception("rich-not-applied retried");
 }
 public static void ValueIgnoredFallsBack(){
  // Electron (github.exe): SetValue is accepted but the renderer never applies it -> one SendInput try.
  Prep(true,"prefix draft suffix");el.hybrid=true;el.mirror=true;el.p.IgnoreSet=true;
  var r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||(string)r["stage"]!="ok:sendinput-ok"||el.t.value!="prefix FIX suffix"||el.p.Writes!=2)
   throw new Exception("value-ignored fallback failed: "+r["reason"]+" "+r["stage"]+" "+el.t.value+" writes "+el.p.Writes);
  // No TextPattern to fall back on: nothing typed, reported as not applied.
  Prep(false,"prefix draft suffix");el.p.IgnoreSet=true;
  r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if((bool)r["ok"]||(string)r["reason"]!="write-not-applied"||(string)r["stage"]!="value+textpattern"||el.p.Writes!=1||el.p.Value!="prefix draft suffix")
   throw new Exception("value-ignored no-text failed: "+r["reason"]+" "+r["stage"]);
  // SendInput also ignored: one try only, then not applied.
  Prep(true,"prefix draft suffix");el.hybrid=true;el.mirror=true;el.p.IgnoreSet=true;el.t.ignoreWrite=true;
  r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if((bool)r["ok"]||(string)r["reason"]!="write-not-applied"||(string)r["stage"]!="ack-timeout:value+sendinput"||el.p.Writes!=2)
   throw new Exception("value-ignored both failed: "+r["reason"]+" "+r["stage"]+" writes "+el.p.Writes);
 }
 public static void AutoOk(){
  Prep(false,"prefix draft suffix");
  var r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.p.Value!="prefix FIX suffix"||el.p.Writes!=1)throw new Exception("auto-ok failed: "+r["reason"]);
  Prep(true,"prefix draft suffix");
  r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.t.value!="prefix FIX suffix")throw new Exception("auto-ok rich failed: "+r["reason"]+" "+r["stage"]);
 }
 public static void AutoUnfocused(){
  Prep(true,"prefix draft suffix");fgOk=false;
  var r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if((bool)r["ok"]||(string)r["reason"]!="not-focused"||el.p.Writes!=0||el.t.value!="prefix draft suffix")throw new Exception("auto-unfocused wrote: "+r["reason"]);
  locked=true;
  r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if((bool)r["ok"]||(string)r["reason"]!="not-focused"||el.p.Writes!=0)throw new Exception("auto-locked wrote: "+r["reason"]);
  locked=false;fgOk=true; // user clicks the button with the field focused again
  r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.t.value!="prefix FIX suffix"||el.p.Writes!=1)throw new Exception("manual after auto-skip failed: "+r["reason"]);
 }
 public static void Ambiguous(){
  reviews.Clear();el=new AutomationElement();el.p.Value="draft draft";locked=false;elevated=false;
  if((bool)ReviewRaw("reviewcapture","key",1,2,"field1","draft")["ok"])throw new Exception("ambiguous anchor accepted");
 }
 public static void SearchReplace(){
  // 1. User typed/dictated extra text before & after the draft -> replaces ONLY the draft span!
  reviews.Clear();el=new AutomationElement();el.p.Value="Mở đầu. Câu nháp cần thay. Kết thúc.";locked=false;exists=true;elevated=false;
  if(!(bool)ReviewRaw("reviewcapture","k1",1,2,"field1","Câu nháp cần thay.")["ok"])throw new Exception("sr1 capture");
  el.p.Value="Thêm đầu. Mở đầu. Câu nháp cần thay. Kết thúc. Nói thêm câu nữa.";
  var r1=ReviewRaw("reviewreplace","k1",0,0,null,"Câu chuẩn đã sửa.");
  if(!(bool)r1["ok"]||el.p.Value!="Thêm đầu. Mở đầu. Câu chuẩn đã sửa. Kết thúc. Nói thêm câu nữa.")throw new Exception("sr1 replace failed: "+el.p.Value);

  // 2. Screenshot case: long draft where 1 word changed ("cái tựa hơn." -> "cái tiên hơn.") -> fuzzy span search replaces exact paragraph!
  reviews.Clear();el=new AutomationElement();
  string d2="Phần duyệt và thay đoạn không có thay được ngay và chính xác cái đoại nên dùng kiểu mà sợt cho một thay thế chính xắc luôn và cái đuạn mà mình cần đó để cho cái tựa hơn.";
  string editedBox="Ghi chú trên.\nPhần duyệt và thay đoạn không có thay được ngay và chính xác cái đoại nên dùng kiểu mà sợt cho một thay thế chính xắc luôn và cái đuạn mà mình cần đó để cho cái tiên hơn.\nGhi chú dưới.";
  string fixed2="Phần duyệt và thay đoạn không thay được ngay và chính xác cái đoạn nên dùng kiểu mà search cho một thay thế chính xác luôn và cái đoạn mà mình cần đó để cho tiện hơn.";
  el.p.Value=d2;
  if(!(bool)ReviewRaw("reviewcapture","k2",1,2,"field1",d2)["ok"])throw new Exception("sr2 capture");
  el.p.Value=editedBox;
  var r2=ReviewRaw("reviewreplace","k2",0,0,null,fixed2);
  if(!(bool)r2["ok"]||el.p.Value!=("Ghi chú trên.\n"+fixed2+"\nGhi chú dưới."))throw new Exception("sr2 fuzzy replace failed: "+el.p.Value);
 }
 static void Plan(string current,string seg,string rep,bool ok,string want,string why){
  int cs,ol;string nc,ex,reason;
  bool r=SegmentPlan(current,seg,rep,out cs,out ol,out nc,out ex,out reason);
  if(r!=ok||(ok&&ex!=want)||(!ok&&reason!=why))throw new Exception("segment-plan "+seg+" -> "+r+" "+reason+" "+ex);
 }
 public static void SegmentPlanCases(){
  Plan("toi di hoc. Them sau","toi di hoc.","Tôi đi học.",true,"Tôi đi học. Them sau",null);
  Plan("Chen truoc. toi di hoc.","toi di hoc.","Tôi đi học.",true,"Chen truoc. Tôi đi học.",null);
  Plan("Truoc. toi di hoc. Sau","toi di hoc.","Tôi đi học.",true,"Truoc. Tôi đi học. Sau",null);
  Plan("toi di hok that cham chi. tiep","toi di hoc that cham chi.","Tôi đi học thật chăm chỉ.",false,null,"segment-edited");
  Plan("toi di. toi di.","toi di.","Tôi đi.",false,null,"segment-ambiguous");
  Plan("khac hoan toan","toi di hoc.","Tôi đi học.",false,null,"segment-missing");
  Plan("toi\u00a0di hoc tiep","toi di hoc","tôi đi học",true,"tôi đi học tiep",null);
  Plan("toi di hoc. tiep","toi di hoc. ","toi di hoc.",false,null,"no-change");
  int cs,ol;string nc,ex,reason;
  if(!SegmentPlan("Mo dau. toi di hoc roi. Viet tiep","toi di hoc roi.","toi đi học roi.",out cs,out ol,out nc,out ex,out reason)||nc!="đi học"||cs!=12||ol!=6||ex!="Mo dau. toi đi học roi. Viet tiep")
   throw new Exception("segment-plan core: "+nc+" "+cs+" "+ol+" "+ex);
  if(ShiftCaret(3,5,4,6)!=3||ShiftCaret(20,5,4,6)!=22||ShiftCaret(7,5,4,6)!=11||ShiftCaret(-1,5,4,6)!=-1)throw new Exception("shift-caret");
 }
 public static void AutoAppendAfter(){
  Prep(false,"prefix draft suffix");el.p.Value="prefix draft suffix tiếp";
  var r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.p.Value!="prefix FIX suffix tiếp")throw new Exception("auto-append value failed: "+r["reason"]+" "+el.p.Value);
  Prep(true,"prefix draft suffix",true);el.t.value="prefix draft suffix tiếp";el.t.selS=el.t.selE=-1;
  r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.t.value!="prefix FIX suffix tiếp"||(string)r["caret"]!="restored"||el.t.selS!=el.t.value.Length||el.t.selE!=el.t.value.Length)
   throw new Exception("auto-append rich failed: "+r["reason"]+" "+r["stage"]+" "+el.t.value+" sel "+el.t.selS+"/"+el.t.selE);
 }
 public static void AutoInsertBefore(){
  Prep(true,"prefix draft suffix",true);el.t.value="Them. prefix draft suffix";el.t.selS=el.t.selE=5;
  var r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.t.value!="Them. prefix FIX suffix"||(string)r["caret"]!="restored"||el.t.selS!=5||el.t.selE!=5)
   throw new Exception("auto-insert-before failed: "+r["reason"]+" "+el.t.value+" sel "+el.t.selS);
 }
 public static void AutoEditedKeepsAnchor(){
  string d="Câu nháp cần thay thế dài.";
  reviews.Clear();el=new AutomationElement();el.p.Value=d;locked=false;exists=true;elevated=false;fgOk=true;idleMs=10000;
  if(!(bool)ReviewRaw("reviewcapture","k",1,2,"field1",d)["ok"])throw new Exception("edited capture");
  el.p.Value="Câu nháp cần thay thể dài. tiếp";
  var r=ReviewRaw("reviewreplaceauto","k",0,0,null,"Câu nháp cần thay thế dài lắm.");
  if((bool)r["ok"]||(string)r["reason"]!="draft-edited"||el.p.Writes!=0||el.p.Value!="Câu nháp cần thay thể dài. tiếp")throw new Exception("auto-edited wrote: "+r["reason"]);
  r=ReviewRaw("reviewreplace","k",0,0,null,"Câu nháp cần thay thế dài lắm.");
  if(!(bool)r["ok"]||el.p.Value!="Câu nháp cần thay thế dài lắm. tiếp")throw new Exception("manual after auto-edited failed: "+r["reason"]+" "+el.p.Value);
 }
 public static void AutoTypingKeepsAnchor(){
  Prep(false,"prefix draft suffix");idleMs=0;
  var r=ReviewRaw("reviewreplaceauto","key",0,0,null,"FIX");
  if((bool)r["ok"]||(string)r["reason"]!="user-typing"||el.p.Writes!=0)throw new Exception("auto-typing wrote: "+r["reason"]);
  idleMs=10000;
  r=ReviewRaw("reviewreplace","key",0,0,null,"FIX");
  if(!(bool)r["ok"]||el.p.Value!="prefix FIX suffix")throw new Exception("manual after auto-typing failed: "+r["reason"]);
 }
}
'@
Add-Type -TypeDefinition ($head+$slice+$tail) -ReferencedAssemblies WindowsBase
foreach($case in @('exact','delayed','capture-delayed','changed','duplicate-after-capture','rid','password','readonly','locked','gone','elevated','expired','rich','rich-changed','rich-selection','rich-readonly','rich-empty-value','rich-selection-wrong')) {
 [AnchorHarness]::Check($case); Write-Output ('PASS '+$case)
}
[AnchorHarness]::Ambiguous();Write-Output 'PASS ambiguous'
[AnchorHarness]::SearchReplace();Write-Output 'PASS search-replace-exact-and-fuzzy'
[AnchorHarness]::RichTrailingNewline();Write-Output 'PASS rich-trailing-newline'
[AnchorHarness]::RichShiftedFind();Write-Output 'PASS rich-shifted-findtext'
[AnchorHarness]::RichNotApplied();Write-Output 'PASS rich-not-applied'
[AnchorHarness]::ValueIgnoredFallsBack();Write-Output 'PASS value-ignored-falls-back-to-sendinput'
[AnchorHarness]::AutoOk();Write-Output 'PASS auto-ok'
[AnchorHarness]::AutoUnfocused();Write-Output 'PASS auto-unfocused'
[AnchorHarness]::SegmentPlanCases();Write-Output 'PASS segment-plan'
[AnchorHarness]::AutoAppendAfter();Write-Output 'PASS auto-append-after'
[AnchorHarness]::AutoInsertBefore();Write-Output 'PASS auto-insert-before'
[AnchorHarness]::AutoEditedKeepsAnchor();Write-Output 'PASS auto-edited-keeps-anchor'
[AnchorHarness]::AutoTypingKeepsAnchor();Write-Output 'PASS auto-typing-keeps-anchor'
