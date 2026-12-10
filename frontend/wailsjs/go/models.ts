export namespace desktop {
	
	export class BrowserInfo {
	    path: string;
	    name: string;
	    source: string;
	
	    static createFrom(source: any = {}) {
	        return new BrowserInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.name = source["name"];
	        this.source = source["source"];
	    }
	}
	export class BrowserLaunchResult {
	    browserPath: string;
	    profileDir: string;
	    proxyAddr: string;
	    pid: number;
	
	    static createFrom(source: any = {}) {
	        return new BrowserLaunchResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.browserPath = source["browserPath"];
	        this.profileDir = source["profileDir"];
	        this.proxyAddr = source["proxyAddr"];
	        this.pid = source["pid"];
	    }
	}

}

