const test = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {visibleEvents} = require('./visible-events');
test('redacts before PC snapshot transfer and keeps stable visible IDs across new snapshots', () => {
  const value = randomBytes(32).toString('hex');
  const message = {type:'response_item',timestamp:'2026-10-01T00:00:00Z',payload:{type:'message',role:'assistant',channel:'final',content:[{type:'text',text:'Bearer '+value}]}};
  const analysis = {...message,payload:{...message.payload,channel:'analysis',content:[{type:'text',text:'excluded reasoning'}]}};
  const first = visibleEvents(JSON.stringify(message),'session-1');
  const second = visibleEvents([message,analysis].map(JSON.stringify).join('\n'),'session-1');
  assert.equal(first.length,1); assert.equal(second.length,1);
  assert.equal(first[0].event_id,second[0].event_id);
  assert.ok(!JSON.stringify(first).includes(value));
  assert.ok(!JSON.stringify(second).includes('excluded reasoning'));
  assert.equal(visibleEvents(JSON.stringify({arbitrary_state:{text:'unsupported'}}),'session-1').length,0);
  assert.equal(visibleEvents(JSON.stringify({role:'user',text:'no time evidence'}),'session-1').length,0);
});
