"""Create and drop throwaway PostgreSQL databases for tests.

Command line, for tests not written in Python:
    python temporary_database.py create        prints the new database's URL
    python temporary_database.py drop URL
"""
import os
import sys
import uuid
from contextlib import contextmanager

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

PREFIX = 'spokiy_test_'
DEFAULT_URL = 'postgresql://spokiy:spokiy@127.0.0.1:54329/postgres'


def server_url():
    # Deliberately ignores DATABASE_URL, so tests cannot reach the real database.
    url = os.getenv('TEST_DATABASE_URL') or DEFAULT_URL
    if conninfo_to_dict(url).get('host') not in ('localhost', '127.0.0.1', '::1'):
        raise RuntimeError('Tests only run against a local PostgreSQL server; check TEST_DATABASE_URL')
    return url


def connect():
    try:
        return psycopg.connect(server_url(), autocommit=True, connect_timeout=5)
    except psycopg.OperationalError as error:
        raise RuntimeError(f'Cannot use the test PostgreSQL; run "docker compose up -d --wait" first ({error})') from error


def create():
    name = PREFIX + uuid.uuid4().hex
    with connect() as connection:
        connection.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(name)))
    return make_conninfo(server_url(), dbname=name)


def drop(url):
    name = conninfo_to_dict(url)['dbname']
    if not name.startswith(PREFIX):
        raise RuntimeError(f'Refusing to drop {name}: not a test database')
    with connect() as connection:
        connection.execute(sql.SQL('DROP DATABASE IF EXISTS {} WITH (FORCE)').format(sql.Identifier(name)))


@contextmanager
def temporary_database():
    url = create()
    try:
        yield url
    finally:
        drop(url)


if __name__ == '__main__':
    if sys.argv[1:] == ['create']:
        print(create())
    elif len(sys.argv) == 3 and sys.argv[1] == 'drop':
        drop(sys.argv[2])
    else:
        sys.exit(__doc__)
