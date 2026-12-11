import { handleAdmin } from '../server/admin-handler.js';

export default {
    fetch(request) {
        return handleAdmin(request);
    }
};
