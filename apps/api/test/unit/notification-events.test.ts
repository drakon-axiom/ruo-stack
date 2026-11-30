import {expect,it} from 'vitest';
import {classifyNotification,EVENT_RULES,eventLabel} from '../../src/services/email-notifications/events.ts';
import {EMAIL_TEMPLATES} from '../../src/services/email-notifications/templates.ts';
it('routes every registered type and never invents a template',()=>{
 for(const [action,rules] of Object.entries(EVENT_RULES)){const out=classifyNotification(action,{},{blocker:'awaiting_funds'});for(const r of rules){expect(EMAIL_TEMPLATES[r.type]).toBeTruthy();expect(r.audiences.length).toBeGreaterThan(0);}if(!action.includes('order_')&&!action.includes('subscription'))expect(out.length).toBeGreaterThan(0);}
 expect(classifyNotification('brand.signup',{},{}).map(r=>[r.type,r.audiences])).toEqual([['customer_signup_ops',['ops']],['customer_welcome',['owner']]]);
 expect(classifyNotification('admin.created',{},{}).map(r=>r.type)).toEqual(['admin_created_ops']);
});
it('suppresses unchanged transitions and only sends actionable order/payment transitions',()=>{
 expect(classifyNotification('brand.suspended',{status:'suspended'},{status:'suspended'})).toEqual([]);
 expect(classifyNotification('notify.order_updated',{blocker:'awaiting_funds'},{blocker:'awaiting_funds'})).toEqual([]);
 expect(classifyNotification('notify.order_created',{}, {blocker:'none'})).toEqual([]);
 expect(classifyNotification('notify.order_created',{}, {blocker:'awaiting_funds'})[0]?.type).toBe('order_action_required');
 expect(classifyNotification('notify.subscription_changed',{status:'past_due'},{status:'active'})[0]?.type).toBe('membership_recovered');
 expect(classifyNotification('notify.subscription_changed',{status:'active'},{status:'active'})).toEqual([]);
});

it('labels payment transitions from the actual state change',()=>{expect(eventLabel('notify.subscription_changed',{status:'past_due'},{status:'active'})).toBe('Your membership payment recovered');expect(eventLabel('notify.subscription_changed',{status:'active'},{status:'past_due'})).toBe('Membership payment needs attention');});
