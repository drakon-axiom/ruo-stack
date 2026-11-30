import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {EmailTemplates} from '../src/screens/notifications/EmailTemplates.js';
const f=vi.hoisted(()=>({api:vi.fn()}));vi.mock('../src/lib/api.js',()=>({api:f.api}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('edits, previews and restores a named template while passing its version',async()=>{
 const data={variables:['name'],templates:[{type:'customer_welcome',audience:'customer',recipients:'Customer account owner.',label:'Welcome',subject:'Original',body:'Hello {{name}}',htmlBody:'<p>Hello {{name}}</p>',version:0,custom:false}]};
 f.api.mockImplementation(async(path:string)=>path.endsWith('/preview')?{subject:'Preview',text:'Hello sample',html:'<p>Hello sample</p>'}:path==='/api/admin/email/templates'?data:{});
 render(<EmailTemplates/>);await screen.findByDisplayValue('Original');
 fireEvent.change(screen.getByLabelText('Subject'),{target:{value:'Updated'}});fireEvent.click(screen.getByRole('button',{name:'Preview'}));const frame=await screen.findByTitle('Email preview');expect(frame.getAttribute('sandbox')).toBe('');expect(frame.getAttribute('srcdoc')).toContain('<p>Hello sample</p>');fireEvent.click(screen.getByRole('button',{name:'Plain text'}));expect(await screen.findByText('Hello sample')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Save template'}));await waitFor(()=>expect(f.api).toHaveBeenCalledWith('/api/admin/email/templates/customer_welcome/save',expect.objectContaining({body:{subject:'Updated',body:'Hello {{name}}',htmlBody:'<p>Hello {{name}}</p>',version:0}})));
 fireEvent.click(screen.getByRole('button',{name:'Restore original'}));await waitFor(()=>expect(f.api).toHaveBeenCalledWith('/api/admin/email/templates/customer_welcome/reset',expect.objectContaining({body:{version:0}})));
});
