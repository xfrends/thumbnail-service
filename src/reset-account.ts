// Removes the dashboard account and its sessions; the next visit shows the registration form again. Thumbnails stay.
import { Store } from './store.ts';

const store = new Store(process.env.DATA_DIR || 'data');
store.removeAccount();
store.close();
console.log('Dashboard account removed. Open the dashboard to register again.');
