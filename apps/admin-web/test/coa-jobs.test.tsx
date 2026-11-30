import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CoaJobs } from '../src/screens/catalog/CoaJobs.js';
const f=vi.hoisted(()=>({api:vi.fn()}));
vi.mock('../src/lib/api.js',()=>({api:f.api}));
vi.mock('../src/screens/fulfillment/StoreMapping.js',()=>({StoreMapping:()=>null}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('explains rejected authentication without presenting an unknown queue as zero',async()=>{
 f.api.mockRejectedValue({status:401});render(<CoaJobs writable/>);
 expect(await screen.findByRole('alert')).toHaveProperty('textContent',expect.stringContaining('Sign in again'));
 expect(screen.getByRole('link',{name:'Sign in again'}).getAttribute('href')).toBe('/login');
 expect(screen.queryByText(/0 pending \/ failed/)).toBeNull();
});
it('clears a transient error after refreshing and reports a confirmed empty queue',async()=>{
 f.api.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({jobs:[]});render(<CoaJobs writable/>);
 await screen.findByRole('alert');fireEvent.click(screen.getByRole('button',{name:'Refresh jobs'}));
 await waitFor(()=>expect(screen.queryByRole('alert')).toBeNull());
 expect(await screen.findByText(/0 pending \/ failed/)).toBeTruthy();
});
it('distinguishes missing permission from a synchronization failure',async()=>{
 f.api.mockRejectedValue({status:403});render(<CoaJobs writable={false}/>);
 expect(await screen.findByRole('alert')).toHaveProperty('textContent',expect.stringContaining('permission'));
 expect(screen.queryByRole('link',{name:'Sign in again'})).toBeNull();
});
