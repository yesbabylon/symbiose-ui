import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';

import { ReplaySubject } from 'rxjs';

import { UserClass } from '../classes/user.class';
import { EnvService } from './env.service';
import { EqualUIService } from './eq.service';

export type AuthMethod = 'pwd' | 'totp' | 'emailotp' | 'passkey';

export type ChallengeAuthMethod = 'totp' | 'email_otp';

export interface AuthResponse {
    status: 'authenticated' | 'challenge';
    auth_token?: string;
    challenge?: {
        method: ChallengeAuthMethod;
        data?: any;
    };
}

@Injectable({
    providedIn: 'root'
})

/**
 * This service offers a getObservable() method allowing to access an Observable that any component can subscribe to.
 * Subscribers will always receive the latest emitted value as a User object.
 *
 * authenticate(), authenticateWith() and signOut() synchronize the observable
 * with the authentication state owned by equal-ui.
 */
export class AuthService {
    readonly MAX_RETRIES = 2;

    // current User
    private _user: UserClass = new UserClass();

    // internal counter for preventing infinite-loop in case of server error
    private retries = 0;

    // timestamp of last auth
    public last_auth_time: number;

    private observable: ReplaySubject<any>;

    private readonly equal: EqualUIService;


    /**
     * #todo - make this private
     */
    public get user(): any {
        return this._user;
    }

    private set user(user: UserClass) {
        this._user = Object.assign(new UserClass(), user ?? {});
        // notify subscribers
        this.observable.next(this._user);
    }

    public getObservable(): ReplaySubject<any> {
        return this.observable;
    }
    /**
     * As retrieving user is asynchronous, the getObservable method should be preferred.
     * @deprecated
     */
    public getUser(): UserClass {
        return this._user;
    }


    constructor(
        private http: HttpClient,
        private env: EnvService,
        equal?: EqualUIService
    ) {
        this.equal = equal ?? new EqualUIService();
        this.observable = new ReplaySubject<any>(1);
        this.last_auth_time = -1;
    }


    /**
     * Upon success, this method updates the `user` member of the class accordingly to the object received.
     * Otherwise, it relays the error raised by the shared equal-ui runtime.
     */
    public async authenticate() {
        console.debug('AuthService::authenticate');

        // Reuse the user loaded by the shared equal-ui runtime.
        this.applyUser(await this.equal.getUser());
    }

    /**
     * Assert a user is member of a given group
     */
    public hasGroup(group: string): boolean {
        let result = false;
        const target_group = group.replace('*', '');
        // get list of groups current user is assigned to
        if(this.user.groups) {
            for(let group_name of this.user.groups) {
                // check if given group is part of the array
                if(group_name.indexOf(target_group) === 0) {
                    result = true;
                    break;
                }
            }
        }
        return result;
    }

    public async signOut() {
        const environment: any = await this.env.getEnv();
        // send a request to revoke access_token and remove the HTTP cookie
        const response = await this.http.get<void>(
            environment.backend_url + '?do=user_signout',
            {
                observe: 'response'
            }
        ).toPromise();
        // explicit failure in case of unexpected server response
        if(!response || response.status !== 205) {
            throw new Error('invalid_signout_response');
        }
        // Keep the equal-ui runtime and Angular subscribers in sync.
        await this.equal.clearUser();
        this.user = new UserClass();
    }

    /**
     * Attempts authentication using the requested method.
     *
     * When authentication is complete, the user session is refreshed through
     * the shared equal-ui runtime. A challenge is returned to the caller without
     * making a `/userinfo` request, so the application can decide which UI to display.
     *
     * @throws HttpErrorResponse HTTP error that occurred during authentication
     */
    public async authenticateWith(method: AuthMethod, credentials: any, authToken?: string): Promise<AuthResponse> {
        const environment: any = await this.env.getEnv();
        const data = await this.http.post<any>(
            environment.rest_api_url + `auth/${method}`,
            {
                ...credentials,
                ...(authToken ? {auth_token: authToken} : {})
            }
        ).toPromise();

        const result = this.normalizeAuthResponse(data);

        if(result.status === 'authenticated') {
            // The session changed: explicitly refresh the single shared user.
            this.applyUser(await this.equal.refreshUser());
        }

        return result;
    }

    /**
     * @deprecated Use `authenticateWith('pwd', {login, password})` instead.
     */
    public async signIn(login: string, password: string) {
        const result = await this.authenticateWith('pwd', {login, password});

        if(result.status === 'challenge') {
            return {
                mfa_required: true,
                auth_token: result.auth_token,
                ...result.challenge?.data
            };
        }
    }

    private normalizeAuthResponse(data: any): AuthResponse {
        if(data && (data.status === 'authenticated' || data.status === 'challenge')) {
            return data;
        }

        return {status: 'authenticated'};
    }

    private applyUser(data: any): void {
        this.last_auth_time = Date.now();

        // update local user object and notify subscribers
        this.user = data as UserClass;
    }

    /**
     * Sends a request for new User account creation.
     * Upon success, the response from the server should have a 201 status. No body is expected.
     *
     * @param login     Email address of the user to log in.
     * @param password  Untouched string of password given by user.
     * @param resend    Message identifier previously received and requested to be re-sent. Defaults to 0 for first request.
     *
     * @returns Promise
     * @throws HttpErrorResponse  HTTP error that occurred during user login
     */
    public async signUp(username: string, email: string, password: string, resend: number = 0) {

        const environment:any = await this.env.getEnv();

        return this.http.get<any>(environment.backend_url+'?do=user_signup', {
            params: {
                username: username,
                email: email,
                password: password,
                resend: resend
            }
        }).toPromise();

    }


    /**
     * @param email string  email address related to the account to recover
     * @returns void
     * @throws HttpErrorResponse  HTTP error that occurred during user login
     */
    public async passRecover(email: string) {
        const environment:any = await this.env.getEnv();
        return this.http.get<any>(environment.backend_url+'?do=user_pass-recover', {
            params: {
                email: email
            }
        }).toPromise();
    }

}
