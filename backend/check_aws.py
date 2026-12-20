"""Shows the Amazon DynamoDB tables PulseRoute uses, their TTL setting and item counts."""
import boto3

from main import ENDPOINT, NODES_TABLE, TELEMETRY_TABLE, database


def main() -> None:
    client = database().meta.client
    print(f"DynamoDB endpoint: {ENDPOINT}")
    names = client.list_tables()["TableNames"]
    print(f"boto3 {boto3.__version__} sees tables: {names}")
    for name in (NODES_TABLE, TELEMETRY_TABLE):
        if name not in names:
            print(f"- {name}: MISSING (start the API once so it creates the tables)")
            continue
        ttl = client.describe_time_to_live(TableName=name)["TimeToLiveDescription"]
        count = client.scan(TableName=name, Select="COUNT")["Count"]
        print(f"- {name}: TTL {ttl['TimeToLiveStatus']} on '{ttl.get('AttributeName')}', {count} items")


if __name__ == "__main__":
    main()
