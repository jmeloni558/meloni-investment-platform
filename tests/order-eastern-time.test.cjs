const test=require('node:test');
const assert=require('node:assert/strict');
const source=require('node:fs').readFileSync('order-dashboard.js','latin1');
const code=source.slice(source.indexOf('  const visitZone='),source.indexOf('  function syncEndTimeField'));
const {visitInstant,easternInput}=new Function(code+';return {visitInstant,easternInput}')();

test('Eastern visits round-trip in winter and summer including midnight',()=>{
  for(const [wall,utc] of [
    ['2026-12-28T10:00','2026-12-28T15:00:00Z'],
    ['2026-12-28T11:00','2026-12-28T16:00:00Z'],
    ['2027-07-01T00:00','2027-07-01T04:00:00Z'],
    ['2027-07-01T23:30','2027-07-02T03:30:00Z']
  ]){
    assert.equal(+visitInstant(wall),Date.parse(utc));
    assert.equal(easternInput(new Date(utc)),wall);
  }
});
test('reject nonexistent or ambiguous new Eastern times and retain existing Outlook instants',()=>{
  assert.throws(()=>visitInstant('2027-03-14T02:30'),/does not exist/);
  assert.throws(()=>visitInstant('2027-11-07T01:30'),/twice/);
  for(const iso of ['2027-11-07T05:30:00Z','2027-11-07T06:30:00Z']){
    assert.equal(+visitInstant('2027-11-07T01:30',new Date(iso)),Date.parse(iso));
  }
  assert.equal(visitInstant('2027-03-14T03:30')-visitInstant('2027-03-14T01:30'),3600000);
});
