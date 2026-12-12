import hashlib
import os
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock
import psycopg
from fastapi.testclient import TestClient
import server
from server import create_app
from temporary_database import temporary_database

class APITest(unittest.TestCase):
    def test_contract_and_persistence(self):
        with temporary_database() as url:
            with TestClient(create_app(url)) as client:
                self.assertEqual(client.get('/api/health').status_code, 200)
                self.assertEqual(client.get('/api/profile').status_code, 401)
                self.assertEqual(client.get('/api/health', headers={'Origin': 'https://evil.example'}).status_code, 403)
                account = {'email': 'alex@example.com', 'password': 'a-secure-password'}
                register = client.post('/api/auth/register', json=account)
                self.assertEqual(register.status_code, 201)
                self.assertNotIn('password', register.json()['user'])
                self.assertIn('HttpOnly', register.headers['set-cookie'])
                self.assertEqual(client.post('/api/auth/register', json=account).status_code, 409)
                self.assertEqual(client.post('/api/auth/login', json={**account, 'password': 'wrong-password'}).status_code, 401)
                self.assertEqual(client.patch('/api/profile', json={'firstName': 'Alex', 'dailyStepGoal': 8000}).status_code, 200)
                self.assertEqual(client.patch('/api/profile', json={'dateOfBirth': '2020-02-31'}).status_code, 400)
                device_body = {'identifier': 'stm32', 'name': 'Tracker'}
                device = client.post('/api/devices', json=device_body).json()['device']
                self.assertEqual(client.post('/api/devices', json=device_body).json()['device']['id'], device['id'])
                endpoint = f"/api/devices/{device['id']}/measurements"
                sample = {'sampleId': 'boot:1', 'recordedAt': '2026-01-01T12:00:00Z', 'steps': 50, 'heartRate': 75}
                self.assertEqual(client.post(endpoint, json={'measurements': [sample, {**sample, 'steps': -1}]}).status_code, 400)
                self.assertEqual(client.post(endpoint, json={'measurements': [sample]}).json(), {'inserted': 1, 'duplicates': 0})
                self.assertEqual(client.post(endpoint, json={'measurements': [sample]}).json(), {'inserted': 0, 'duplicates': 1})
                bounds = '?from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z'
                self.assertEqual(client.get('/api/activity/summary'+bounds).json()['steps'], 50)
                self.assertEqual(client.get('/api/activity/history'+bounds).json()['days'][0]['averageHeartRate'], 75)
                self.assertEqual(client.post('/api/auth/logout', json={}).status_code, 200)
                self.assertEqual(client.get('/api/auth/me').status_code, 401)
            with psycopg.connect(url) as db:
                salt = '0123456789abcdef0123456789abcdef'
                digest = hashlib.scrypt(b'node-password-123', salt=salt.encode(), n=16384, r=8, p=1, dklen=64).hex()
                db.execute('UPDATE users SET password=%s', (salt + ':' + digest,))
            with TestClient(create_app(url)) as client:
                self.assertEqual(client.post('/api/auth/login', json={'email': 'alex@example.com', 'password': 'node-password-123'}).status_code, 200)
                self.assertEqual(client.get('/api/profile').json()['profile']['firstName'], 'Alex')
                self.assertEqual(client.get('/api/activity/summary'+bounds).json()['steps'], 50)
                self.assertEqual(client.post('/api/auth/logout', content='{}').status_code, 415)
                self.assertEqual(client.post('/api/auth/logout', content='{', headers={'content-type': 'application/json'}).status_code, 400)
    def test_monitoring_requires_explicit_access_and_revocation(self):
        with temporary_database() as url:
            with TestClient(create_app(url)) as user:
                account = user.post('/api/auth/register', json={'email': 'user@example.com', 'password': 'a-secure-password', 'role': 'user'}).json()['user']
                self.assertEqual(account['role'], 'user')
                # Multiple browser sessions share this application's database.
                from fastapi.testclient import TestClient as Client
                admin = Client(user.app)
                stranger = Client(user.app)
                if True:
                    result = admin.post('/api/auth/register', json={'email': 'admin@example.com', 'password': 'a-secure-password', 'role': 'admin'})
                    self.assertEqual(result.json()['user']['role'], 'admin')
                    stranger.post('/api/auth/register', json={'email': 'other@example.com', 'password': 'a-secure-password', 'role': 'admin'})
                    self.assertEqual(user.get('/api/monitoring/users').status_code, 403)
                    self.assertEqual(admin.get('/api/monitoring/users').json()['users'], [])
                    payload = {'userId': account['id'], 'activity': 'Walking', 'confidence': 0.9, 'deviceTime': 123}
                    self.assertEqual(user.post('/api/predictions', json={**payload, 'userId': 'other'}).status_code, 403)
                    self.assertEqual(admin.post('/api/predictions', json=payload).status_code, 403)
                    self.assertEqual(user.post('/api/predictions', json=payload).status_code, 200)
                    grant = user.post('/api/monitoring/grants', json={'email': 'admin@example.com'})
                    self.assertEqual(grant.status_code, 200)
                    self.assertEqual(admin.get('/api/monitoring/users').json()['users'][0]['activity'], 'Walking')
                    self.assertEqual(stranger.get('/api/monitoring/users').json()['users'], [])
                    self.assertEqual(user.post('/api/predictions', json={**payload, 'activity': 'Lying'}).status_code, 200)
                    self.assertEqual(admin.get('/api/monitoring/users').json()['users'][0]['activity'], 'Lying')
                    self.assertEqual(user.delete('/api/monitoring/grants', params={'adminId': grant.json()['admin']['id']}).status_code, 200)
                    self.assertEqual(admin.get('/api/monitoring/users').json()['users'], [])

    def test_sudden_lying_alerts_monitoring_admins(self):
        clock = [datetime.now(timezone.utc).replace(microsecond=0)]
        with temporary_database() as url, mock.patch.object(server, 'now', lambda: clock[0]):
            with TestClient(create_app(url)) as user:
                uid = user.post('/api/auth/register', json={'email': 'user@example.com', 'password': 'a-secure-password'}).json()['user']['id']
                admin, stranger = TestClient(user.app), TestClient(user.app)
                admin.post('/api/auth/register', json={'email': 'admin@example.com', 'password': 'a-secure-password', 'role': 'admin'})
                stranger.post('/api/auth/register', json={'email': 'other@example.com', 'password': 'a-secure-password', 'role': 'admin'})
                user.post('/api/monitoring/grants', json={'email': 'admin@example.com'})
                def send(activity, after=1):
                    clock[0] += timedelta(seconds=after)
                    body = {'userId': uid, 'activity': activity, 'confidence': 0.9, 'deviceTime': 1}
                    self.assertEqual(user.post('/api/predictions', json=body).status_code, 200)
                def alerts(client=admin):
                    return client.get('/api/monitoring/users').json()['alerts']

                send('Walking', 0)
                send('Stationary')
                send('Lying')                 # Within 5 s of walking: an alert.
                send('Lying')                 # Still lying: no second alert.
                found = alerts()
                self.assertEqual([(a['email'], a['fromActivity'], a['toActivity']) for a in found], [('user@example.com', 'Walking', 'Lying')])
                self.assertEqual(alerts(stranger), [])
                send('Running')
                send('Stationary', 3)         # Running is seen to end here.
                send('Lying', 6)              # 6 s later: a calm lie-down.
                send('Stairs')
                send('Lying', 10)             # Same, after a longer pause.
                self.assertEqual(len(alerts()), 1)

                self.assertEqual(stranger.post(f"/api/monitoring/alerts/{found[0]['id']}/dismiss", json={}).status_code, 404)
                self.assertEqual(user.post(f"/api/monitoring/alerts/{found[0]['id']}/dismiss", json={}).status_code, 403)
                self.assertEqual(admin.post(f"/api/monitoring/alerts/{found[0]['id']}/dismiss", json={}).status_code, 200)
                self.assertEqual(alerts(), [])

                send('Running')
                send('Lying')
                self.assertEqual(len(alerts()), 1)
                clock[0] += timedelta(hours=25)
                self.assertEqual(alerts(), [])   # Old alerts leave the panel.

    def test_activity_periods(self):
        clock = [datetime.now(timezone.utc).replace(microsecond=0) - timedelta(days=1)]
        with temporary_database() as url, mock.patch.object(server, 'now', lambda: clock[0]):
            with TestClient(create_app(url)) as client:
                def register(client, email):
                    return client.post('/api/auth/register', json={'email': email, 'password': 'a-secure-password'}).json()['user']['id']
                def send(client, uid, activity, after=0):
                    clock[0] += timedelta(seconds=after)
                    body = {'userId': uid, 'activity': activity, 'confidence': 0.9, 'deviceTime': 1}
                    self.assertEqual(client.post('/api/predictions', json=body).status_code, 200)
                def periods(client, start, end):
                    stamp = {'from': server.iso(start), 'to': server.iso(end)}
                    return client.get('/api/activity/periods', params=stamp).json()
                self.assertEqual(client.get('/api/activity/periods').status_code, 401)
                uid, begin = register(client, 'user@example.com'), clock[0]
                send(client, uid, 'Walking')
                send(client, uid, 'Walking', 20)
                send(client, uid, 'Walking', 20)      # Same activity: one period of 40 s.
                send(client, uid, 'Lying', 10)        # Change: Walking ends here, at 50 s.
                send(client, uid, 'Lying', 30)        # Exactly the allowed gap.
                send(client, uid, 'Lying', 600)       # Tracker was off: a new period.
                other = TestClient(client.app)
                send(other, register(other, 'other@example.com'), 'Running', 1)
                self.assertEqual(other.get('/api/activity/periods', params={'from': server.iso(begin), 'to': server.iso(clock[0] + timedelta(seconds=1))}).json()['totals'], {'Running': 0})

                result = periods(client, begin, clock[0] + timedelta(seconds=1))
                self.assertEqual([(p['activity'], p['seconds']) for p in result['periods']], [('Lying', 0), ('Lying', 30), ('Walking', 50)])
                self.assertEqual(result['totals'], {'Lying': 30, 'Walking': 50})
                # Periods crossing the edges of the range are clipped.
                clipped = periods(client, begin + timedelta(seconds=40), begin + timedelta(seconds=60))
                self.assertEqual(clipped['totals'], {'Lying': 10, 'Walking': 10})

                clock[0] += timedelta(days=31)
                client.post('/api/auth/login', json={'email': 'user@example.com', 'password': 'a-secure-password'})
                self.assertEqual(periods(client, begin, clock[0])['periods'], [])
                send(client, uid, 'Stairs')
            with psycopg.connect(url) as db:
                self.assertEqual(db.execute('SELECT activity FROM activity_periods').fetchall(), [('Stairs',)])

    def test_requires_database_url(self):
        with mock.patch.dict(os.environ):
            os.environ.pop('DATABASE_URL', None)
            with self.assertRaisesRegex(RuntimeError, 'DATABASE_URL is not set'):
                create_app()

    def test_explicit_url_ignores_environment(self):
        with temporary_database() as url, temporary_database() as other:
            with mock.patch.dict(os.environ, {'DATABASE_URL': other, 'DATABASE_URL_UNPOOLED': other}):
                with TestClient(create_app(url)) as client:
                    self.assertEqual(client.get('/api/auth/me').status_code, 401)
            with psycopg.connect(other) as db:
                self.assertIsNone(db.execute("SELECT to_regclass('users')").fetchone()[0])


if __name__ == '__main__':
    unittest.main()
