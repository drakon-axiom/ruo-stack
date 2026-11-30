import {useCallback,useEffect,useState} from 'react';
import {Button,useLiveRefresh} from '@ruostack/ui';
import {api} from '../lib/api.js';
import {useNavigate} from 'react-router-dom';
export function NotificationBadge(){const [unread,setUnread]=useState<number>();const navigate=useNavigate();const load=useCallback(async()=>{try{const r=await api<{unread:number}>('/api/admin/notifications?offset=0');setUnread(r.unread);}catch{setUnread(undefined);}},[]);useEffect(()=>{void load();const refresh=()=>void load();window.addEventListener('notifications-read',refresh);return()=>window.removeEventListener('notifications-read',refresh);},[load]);useLiveRefresh(load);return <Button variant="ghost" size="sm" onClick={()=>navigate('/notifications')}>Notifications{unread===undefined?'':` (${unread})`}</Button>;}
